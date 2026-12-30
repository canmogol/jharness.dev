package dev.jharness.sandbox;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.HttpSettings;
import dev.jharness.config.Settings;
import dev.jharness.config.Timeouts;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.lsp.LanguageServers;
import dev.jharness.mcp.McpServers;
import dev.jharness.net.EgressProxy;
import dev.jharness.net.NetworkRules;
import dev.jharness.net.RulesFile;
import dev.jharness.net.http.HttpClients;
import dev.jharness.net.http.HttpOperations;
import dev.jharness.process.BuildOperations;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executables;
import dev.jharness.process.GitOperations;
import dev.jharness.process.JavaSearch;
import dev.jharness.process.ProcessRunner;
import dev.jharness.process.Search;
import dev.jharness.process.ToolDefinitions;
import dev.jharness.security.Caller;
import dev.jharness.security.Decision;
import dev.jharness.security.AnyCase;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.graalvm.polyglot.HostAccess;

/** The original's own api, asked the sessions of a file made by compare.ts: one line of JSON for each, a list of texts, in order. */
public final class Answers {
    /** Halves of characters, which some questions have, have no UTF-8. */
    static final ObjectMapper ASCII = new ObjectMapper().configure(com.fasterxml.jackson.core.JsonGenerator.Feature.ESCAPE_NON_ASCII, true);
    static final Map<String, Method> METHODS = new HashMap<>();
    static final Map<Path, ChildSandbox> BOXES = new HashMap<>();

    static {
        for (Method m : HostApi.class.getDeclaredMethods()) {
            if (m.isAnnotationPresent(HostAccess.Export.class)) {
                METHODS.put(m.getName(), m);
            }
        }
    }

    public static void main(String[] args) throws Exception {
        try (var out = Files.newBufferedWriter(Path.of(args[1]))) {
            for (String line : Files.readAllLines(Path.of(args[0]))) {
                var a = Json.array();
                new Answers(Json.parse(line)).run().forEach(a::add);
                out.write(ASCII.writeValueAsString(a));
                out.newLine();
            }
        }
        System.exit(0);
    }

    final JsonNode q;
    final Path base;
    final Path ws;
    final Path home;
    final List<String> said = new ArrayList<>();
    BuildOperations builds;
    McpServers mcp;
    volatile boolean over;
    int asked;
    int hooked;

    Answers(JsonNode q) {
        this.q = q;
        base = Path.of(q.get("base").asText());
        ws = base.resolve("ws");
        home = base.resolve(q.get("home").asText());
    }

    // ---- The world, as compare.ts makes it too ----

    static void wipe(Path p) throws IOException {
        if (!Files.exists(p, LinkOption.NOFOLLOW_LINKS)) {
            return;
        }
        if (Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS)) {
            Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rwx------"));
            List<Path> in;
            try (Stream<Path> l = Files.list(p)) {
                in = l.toList();
            }
            for (Path x : in) {
                wipe(x);
            }
        }
        Files.delete(p);
    }

    static void exec(Path dir, List<String> cmd) throws Exception {
        ProcessBuilder b = new ProcessBuilder(cmd).directory(dir.toFile()).redirectErrorStream(true);
        b.environment().clear();
        b.environment().putAll(Map.of(
                "PATH", "/usr/bin:/bin", "HOME", "/nonexistent", "LC_ALL", "C.UTF-8", "GIT_CONFIG_GLOBAL", "/dev/null", "GIT_CONFIG_NOSYSTEM", "1",
                "GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z", "GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z"));
        Process p = b.start();
        p.getInputStream().readAllBytes();
        p.waitFor();
    }

    void make(JsonNode s) throws Exception {
        Path p = base.resolve(s.path("at").asText(""));
        switch (s.get("do").asText()) {
            case "dir" -> Files.createDirectories(p);
            case "file" -> {
                if (Files.exists(p) && Files.readAttributes(p, java.nio.file.attribute.BasicFileAttributes.class).isOther()) {
                    return;
                }
                Files.createDirectories(p.getParent());
                Files.write(p, s.has("size") ? new byte[s.get("size").asInt()] : s.get("text").asText().getBytes(s.has("latin1") ? StandardCharsets.ISO_8859_1
                        : StandardCharsets.UTF_8));
            }
            case "appears" -> {
                if (!Files.exists(p)) {
                    Files.writeString(p, s.get("text").asText());
                }
            }
            case "many" -> {
                Files.createDirectories(p);
                for (int i = 0; i < s.get("n").asInt(); i++) {
                    Files.writeString(p.resolve("f" + i), "x");
                }
            }
            case "link" -> Files.createSymbolicLink(p, Path.of(s.get("to").asText()));
            case "hard" -> Files.createLink(p, base.resolve(s.get("to").asText()));
            case "fifo" -> exec(base, List.of("mkfifo", p.toString()));
            case "rm" -> wipe(p);
            case "mv" -> Files.move(p, base.resolve(s.get("to").asText()), StandardCopyOption.REPLACE_EXISTING);
            case "chmod" -> Files.setPosixFilePermissions(p, PosixFilePermissions.fromString(s.get("bits").asText()));
            case "git" -> {
                List<String> cmd = new ArrayList<>(List.of("git"));
                s.get("args").forEach(a -> cmd.add(a.asText()));
                exec(ws, cmd);
            }
            case "tools", "mcp" -> {
                // By the gate.
            }
            default -> throw new IllegalArgumentException(s.toString());
        }
    }

    void tried(JsonNode steps) {
        for (JsonNode s : steps) {
            try {
                make(s);
            } catch (Exception e) {
                // Not there any more, or already: the same on both sides.
            }
        }
    }

    void snapshot(String what) throws Exception {
        StringBuilder b = new StringBuilder(what);
        List<Path> all = new ArrayList<>();
        look(base, all);
        for (Path p : all) {
            String rel = base.relativize(p).toString();
            b.append('\n').append(rel).append(' ');
            if (Files.isSymbolicLink(p)) {
                b.append("-> ").append(Files.readSymbolicLink(p));
            } else if (Files.isDirectory(p)) {
                b.append("folder");
            } else if (Files.isRegularFile(p)) {
                b.append(PosixFilePermissions.toString(Files.getPosixFilePermissions(p))).append(' ');
                b.append(!Files.isReadable(p) ? "closed" : HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(p))), 0, 6);
            } else {
                b.append("other");
            }
        }
        said.add(b.toString());
    }

    void look(Path d, List<Path> all) throws IOException {
        List<Path> in;
        try (Stream<Path> l = Files.list(d)) {
            in = l.sorted((a, b) -> a.toString().compareTo(b.toString())).toList();
        }
        for (Path p : in) {
            String rel = base.relativize(p).toString();
            if (rel.equals("ws/.git") || rel.equals("tmp") || rel.endsWith(".jharness/checkpoints") || rel.endsWith("__pycache__")) {
                continue;
            }
            all.add(p);
            if (Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS) && Files.isReadable(p)) {
                look(p, all);
            }
        }
    }

    // ---- The network: one proxy of the original's own for all sessions, to the server that run.sh started ----

    static final class Net {
        final EgressProxy proxy;
        final ChildSandbox.ProxyRoute route;

        Net() throws Exception {
            Path dir = Files.createTempDirectory(Path.of(System.getenv("COMPARE_NET")), "j");
            Path general = Files.writeString(dir.resolve("general"), "default deny\nallow site.test\n");
            proxy = EgressProxy.start(
                    () -> new NetworkRules(RulesFile.load(general), RulesFile.empty(dir.resolve("project")), true, List.of()), null, new EventBus("s-net"),
                            () -> Origin.main(1),
                    dir.resolve("project"),
                    h -> new InetAddress[] {h.equals("site.test") ? InetAddress.getLoopbackAddress() : InetAddress.ofLiteral("93.184.216.34")});
            proxy.serveUnix(dir.resolve("s"));
            var c = proxy.credentials();
            route = new ChildSandbox.ProxyRoute(proxy.address().getPort(), dir.resolve("s"), c.getUserName(), new String(c.getPassword()));
            HttpClients.useProxy(proxy.address(), proxy.credentials());
        }
    }

    static Net net;

    // ---- What the agent loop would give ----

    final class Gate implements PermissionGate {
        @Override
        public Decision decide(Operation op) {
            JsonNode all = q.get("gate");
            JsonNode a = all.get(asked++ % all.size());
            said.add("asked " + Caller.current() + " " + op.api() + " " + op.kind().wire() + " " + op.summary() + " " + (op.detail() == null ? "null"
                    : Json.write(op.detail())));
            tried(a.path("then"));
            try {
                for (JsonNode s : a.path("then")) {
                    if (s.get("do").asText().equals("tools")) {
                        ToolDefinitions defs = ToolDefinitions.load(home, ws, false);
                        builds.useTools(defs);
                    } else if (s.get("do").asText().equals("mcp")) {
                        mcp.reload(mcpSettings(q.get("mcp").asText()), mcpSettings(s.get("text").asText()));
                    }
                }
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
            String by = a.path("by").asText(null);
            return a.get("allow").asBoolean() ? by == null ? Decision.allow("yes") : new Decision(true, "yes", by) : by == null ? Decision.deny("no")
                    : new Decision(false, "no", by);
        }

        @Override
        public Decision precheck(Operation op) {
            return q.path("precheck").asBoolean() ? Decision.deny("prechecked " + op.api()) : null;
        }
    }

    final class Watching implements Hooks {
        @Override
        public String preTool(String agent, String api, String kind, String summary, ObjectNode detail) {
            said.add("pre " + agent + " " + api + " " + kind + " " + summary + " " + Json.write(detail));
            JsonNode all = q.get("hooks");
            return all.get(hooked++ % all.size()).asText(null);
        }

        @Override
        public void postTool(String agent, String api, String kind, String summary, String status, String result, String error) {
            said.add("post " + agent + " " + api + " " + kind + " " + summary + " " + status + " " + (result == null ? "null" : result) + " " + error);
        }
    }

    ObjectNode changed(String what, String json) {
        if (json != null && json.contains("bad")) {
            throw new IllegalArgumentException("a bad " + what);
        }
        return Json.object().put("summary", "change a " + what).put("path", "p/" + what).put("scope", "project").put("text", String.valueOf(json));
    }

    String applied(String what, ObjectNode asked) throws IOException {
        said.add("applied " + what + " " + Json.write(asked) + " as " + Caller.current());
        if (asked.get("text").asText().contains("fails")) {
            throw new IllegalArgumentException(what + " failed");
        }
        return "{\"done\":\"" + what + "\"}";
    }

    final class Plans implements Planning {
        @Override public String todos(String agent, String json) { return agent + " " + json; }
        @Override public String proposePlan(String agent, String plan) { return agent + " " + plan.length(); }
        @Override public String guide() { return "the guide"; }
        @Override public String mode(String agent) { return "{\"mode\":\"ask\"}"; }
        @Override public String commands() { return "[\"commands\"]"; }
        @Override public ObjectNode commandChange(String json, boolean delete, PermissionGate gate) { return changed("command" + delete, json); }
        @Override public String applyCommandChange(String json, boolean delete, PermissionGate gate,
                ObjectNode asked) throws IOException { return applied("command" + delete, asked); }
        @Override public ObjectNode mountRequest(String json) { return changed("mount", json); }
        @Override public String applyMount(String json, ObjectNode asked) throws IOException { return applied("mount", asked); }
        @Override public String customAgents() { return "[\"agents\"]"; }
        @Override public ObjectNode agentChange(String json, boolean delete, String caller) { return changed("agent" + delete + caller, json); }
        @Override public String applyAgentChange(String json, boolean delete, String caller,
                ObjectNode asked) throws IOException { return applied("agent" + delete + caller, asked); }
        @Override public String functions() { return "[\"functions\"]"; }
        @Override public ObjectNode functionChange(String json, boolean delete, PermissionGate gate) { return changed("function" + delete, json).put("user",
                json != null && json.contains("user")); }
        @Override public String applyFunctionChange(String json, boolean delete, PermissionGate gate,
                ObjectNode asked) throws IOException { return applied("function" + delete, asked); }
        @Override public String skills() { return "[\"skills\"]"; }
        @Override public String skill(String agent, String name, String file) { return agent + " " + name + " " + file; }
        @Override public ObjectNode skillChange(String json) { return changed("skill", json); }
        @Override public String applySkillChange(String json, ObjectNode asked) throws IOException { return applied("skill", asked); }
    }

    static final class Others implements Subagents {
        @Override public String spawn(ObjectNode request) { return "spawned " + Json.write(request) + " as " + Caller.current(); }
        @Override public String models() { return "[\"models\"]"; }
        @Override public String agents() { return "[\"agents\"]"; }
        @Override public String stopAgent(String name) { return "stopped " + name; }
        @Override public String message(ObjectNode request) { throw new IllegalArgumentException("no idle agent " + request.path("agent").asText()); }
    }

    static dev.jharness.config.McpSettings mcpSettings(String text) throws Exception {
        return Settings.parse(text, "test").mcp();
    }

    // ---- One session ----

    List<String> run() throws Exception {
        for (String d : List.of("ws", "home", "mount", "outside", "tmp")) {
            wipe(base.resolve(d));
            Files.createDirectories(base.resolve(d));
        }
        q.get("make").forEach(s -> tried(Json.array().add(s)));
        Files.createDirectories(home.resolve(".jharness"));
        EventBus bus = new EventBus("s-compare");
        int turn = 3;
        Origin origin = new Origin(q.get("agent").asText(), turn);
        List<Path> mounts = new ArrayList<>();
        q.get("mounts").forEach(m -> mounts.add(base.resolve(m.asText())));
        List<String> deny = new ArrayList<>();
        q.get("deny").forEach(m -> deny.add(m.asText()));
        Workspace w = new Workspace(ws);
        FilePolicy files = AnyCase.policy(w, mounts, deny, home);
        ChildSandbox box = BOXES.computeIfAbsent(home, h -> ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, base.resolve("tmp"), h)));
        if (net == null) {
            net = new Net();
        }
        ProcessRunner runner = new ProcessRunner(bus, () -> origin, 30_000, box.withProxy(net.route, ChildSandbox.selfBridgeCommand()));
        List<String> has = new ArrayList<>();
        q.get("has").forEach(h -> has.add(h.asText()));
        Checkpoints cp = has.contains("checkpoints") ? new Checkpoints(home.resolve(".jharness/checkpoints/s"), ws, bus, () -> origin) : null;
        if (has.contains("builds")) {
            ToolDefinitions defs = ToolDefinitions.load(home, ws, false);
            builds = new BuildOperations(runner, w, Timeouts.defaults(), true, defs, BuildOperations.findOnPath(defs, ws), home, null, false);
        }
        LanguageServers lsp = !q.has("servers") ? null : new LanguageServers(
                Settings.parse(q.get("servers").asText(), "test").languageServers(), runner, ws, home, true, bus, () -> origin, files::readsPlain);
        if (has.contains("mcp")) {
            mcp = McpServers.start(mcpSettings(q.get("mcp").asText()), runner, ws, home, n -> null, bus, () -> origin);
        }
        // What someone else does right after a file was saved for /undo, which is right before it is changed.
        bus.subscribe(e -> {
            if (e.type().equals("checkpoint.saved") && q.path("onSaved").has(e.body().get("path").asText())) {
                tried(q.get("onSaved").get(e.body().get("path").asText()));
            }
        });
        bus.subscribe(e -> {
            boolean tool = e.type().startsWith("process.") && e.body().path("executable").asText().matches("python3|tw");
            if (!over && (tool && !e.body().toString().contains("fake_") || !e.type().startsWith("process.") && !e.type().startsWith("lsp.")
                    && !e.type().startsWith("mcp.stopped") && !e.type().startsWith("mcp.connected"))) {
                said.add("! " + e.agent() + " " + e.turn() + " " + e.source() + " " + e.type() + " " + Json.write(e.body()));
            }
        });
        ApiServices s = new ApiServices(
                files, new Gate(), bus, () -> origin,
                q.path("walks").asBoolean() ? new JavaSearch(w, files.denyList()) : Search.create(w, runner,
                        Settings.parse("{\"timeouts\": {\"rg\": \"700ms\"}}", "test").timeouts(), files.denyList()),
                has.contains("git") ? new GitOperations(runner, Executables.resolve("git", ws).orElseThrow(), w, Duration.ofSeconds(30)) : null,
                cp, builds, has.contains("http") ? new HttpOperations(bus, () -> origin, HttpSettings.defaults(), Timeouts.defaults()) : null,
                has.contains("subagents") ? new Others() : null, q.has("hooks") ? new Watching() : null, has.contains("planning") ? new Plans() : null,
                mcp, lsp == null ? null : lsp.code());
        HostApi api = new HostApi(s, new RunClock());
        for (JsonNode c : q.get("calls")) {
            Method m = METHODS.get(c.get(0).asText());
            Object[] a = new Object[m.getParameterCount()];
            for (int i = 0; i < a.length; i++) {
                a[i] = c.path(i + 1).isTextual() ? c.get(i + 1).asText() : null;
            }
            int from = said.size();
            String answer = answer(api, m, a, bus, origin);
            // An intended difference: a file that was refused right before its change keeps its copy in the original, and /undo then puts that over what the
            // user writes later. With that copy gone, everything else that /undo does must be the same.
            if (cp != null && REFUSED.matcher(answer).find()) {
                // The last one saved is the one that was refused.
                said.subList(from, said.size()).stream()
                        .filter(l -> l.contains(" checkpoint.saved ") && !l.contains("on the deny list"))
                        .reduce((x, y) -> y)
                        .ifPresent(l -> cp.forget(turn, ws.resolve(Json.parse(l.substring(l.indexOf('{'))).get("path").asText())));
            }
            said.add("= " + answer);
        }
        // How a server ends that is closed and stopped at once is a race of its own, on both sides.
        over = true;
        if (lsp != null) {
            lsp.close();
        }
        if (mcp != null) {
            mcp.close();
        }
        if (builds != null) {
            builds.close();
        }
        snapshot("after");
        if (cp != null) {
            try {
                said.add("undo " + cp.restore(turn - 1, false).message());
            } catch (IllegalStateException e) {
                said.add("undo failed: " + e.getMessage());
            }
            snapshot("undone");
        }
        return said;
    }

    static final java.util.regex.Pattern REFUSED = java.util.regex.Pattern.compile("changed after it was checked \\(.*\\); nothing was (written|deleted)");

    String answer(HostApi api, Method m, Object[] a, EventBus bus, Origin origin) throws Exception {
        try {
            String r = (String) m.invoke(api, a);
            return m.getName().equals("emit") && r.startsWith("{\"value\"") ? "an id" : r;
        } catch (InvocationTargetException e) {
            if (m.getName().equals("mcp") && e.getCause() instanceof IllegalArgumentException x) {
                // A wrong type of `server` or `tool` leaves the original as an exception of the host, which the agent's code sees too; the port refuses it as
                // any other.
                bus.publish(origin, "api.call", Json.object().put("api", "mcp").put("status", "error").put("summary", "mcp").put("error", x.getMessage()));
                return Json.write(Json.object().put("error", x.getMessage()));
            }
            return "THROWN " + e.getCause() + " for " + Arrays.toString(a);
        }
    }
}
