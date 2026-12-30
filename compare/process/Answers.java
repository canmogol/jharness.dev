package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.jharness.security.AnyCase;
import java.io.BufferedWriter;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.Callable;

/** JHarness's own answers to the questions in a file made by compare.ts, one line of JSON each, in order. */
public final class Answers {
    static final ObjectMapper JSON = new ObjectMapper();

    static List<String> strings(JsonNode n) {
        List<String> out = new ArrayList<>();
        n.forEach(x -> out.add(x.asText()));
        return out;
    }

    static List<Path> paths(JsonNode n) {
        return strings(n).stream().map(Path::of).toList();
    }

    static Map<String, String> map(JsonNode n) {
        Map<String, String> out = new LinkedHashMap<>();
        n.properties().forEach(e -> out.put(e.getKey(), e.getValue().asText()));
        return out;
    }

    static Path path(JsonNode n) {
        return n == null || n.isNull() ? null : Path.of(n.asText());
    }

    static Object tried(Callable<Object> c) {
        try {
            return c.call();
        } catch (OperationException e) {
            return "refused: " + e.getMessage();
        } catch (Exception e) {
            return "error";
        }
    }

    static Object run(JsonNode q) {
        System.setProperty("user.home", q.get("user").asText());
        Path ws = path(q.get("workspace"));
        Path tmp = path(q.get("tmp"));
        ChildSandbox.Policy p;
        if (q.get("home").isNull()) {
            p = new ChildSandbox.Policy(ws, tmp, paths(q.get("hidden")), AnyCase.deny(strings(q.get("deny"))), null, paths(q.get("readable")));
        } else {
            ChildSandbox.Policy s = ChildSandbox.Policy.forSession(ws, tmp, path(q.get("home")), strings(q.get("deny")), map(q.get("moved")));
            p = new ChildSandbox.Policy(ws, tmp, s.hidden(), AnyCase.deny(strings(q.get("deny"))), s.state(), paths(q.get("readable")));
        }
        ChildSandbox.Policy given = p;
        ChildSandbox.Policy policy = new ChildSandbox.Policy(ws, tmp, given.hidden().stream().map(ChildSandbox::realOrAbsolute).toList(), given.deny(), given.state(), given.readable());
        JsonNode r = q.get("reads");
        var reads = new ChildSandbox.Reads(paths(r.get("home")), strings(r.get("workspace")), r.get("deniedFiles").asBoolean());
        var confined = new ChildSandbox.Confined(strings(q.get("confined").get("args")), strings(q.get("confined").get("env")));
        boolean network = q.get("network").asBoolean();
        Path serve = path(q.get("serveSocket"));
        List<Path> writable = paths(q.get("writable"));
        List<Path> real = writable.stream().map(ChildSandbox::realOrAbsolute).toList();
        var g = new ChildSandbox.Grants(real, network, q.get("loopback").asBoolean(), q.get("semaphores").asBoolean(), serve == null ? 0 : 8080, serve,
                q.get("userTemp").asBoolean(), q.get("noWorkspace").asBoolean(), reads, confined);
        var route = q.get("route").isNull() ? null : new ChildSandbox.ProxyRoute(4321, path(q.get("route")), "u", "p", q.get("caller").asText());
        List<String> argv = strings(q.get("argv"));
        Path cwd = path(q.get("cwd"));
        Map<String, String> env = map(q.get("env"));
        boolean hide = ChildSandbox.hidesWorkspace(policy, g, argv, cwd);
        var sockets = new HostSockets(paths(q.get("sockets").get("folders")), paths(q.get("sockets").get("bound")));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("hides", hide);
        out.put("seatbelt", tried(() -> List.of(ChildSandbox.seatbeltProfile(policy, g, route,
                        g.userTemp() ? ChildSandbox.userTemp(path(q.get("temp")), path(q.get("user")), ws) : Optional.empty(), hide)
                .split("\n"))));
        out.put("bubblewrap", tried(() -> {
            var as = new ChildSandbox.Grants(ChildSandbox.writableAsGiven(writable), network, g.loopback(), g.semaphores(), g.serves(), serve, g.userTemp(),
                    g.noWorkspace(), reads, confined);
            var root = ChildSandbox.allowlist(policy, as, List.of(argv), env, sockets.folders());
            return ChildSandbox.bubblewrapArgs(policy, cwd, as, route, ChildSandbox.namedUnder(argv, sockets.folders(), confined.args()), hide, sockets, root);
        }));
        out.put("root", tried(() -> {
            var root = ChildSandbox.allowlist(policy, g, List.of(argv), env, sockets.folders());
            return List.of(root.readable().toString(), root.reads().toString());
        }));
        out.put("seen", tried(() -> {
            var h = ChildSandbox.hidden(policy, g, hide).hides();
            return strings(q.get("files")).stream().map(f -> h.test(Path.of(f)) ? "1" : "0").reduce("", String::concat);
        }));
        return out;
    }

    static Object text(JsonNode q) {
        String s = q.get("text").asText();
        return switch (q.get("ask").asText()) {
            case "redact" -> {
                StreamRedactor r = new StreamRedactor(strings(q.get("secrets")));
                StringBuilder b = new StringBuilder();
                for (String x : strings(q.get("reads"))) {
                    b.append(r.feed(x)).append('|');
                }
                yield b.append(r.finish()).toString();
            }
            case "listing" -> HostSockets.parse(s).stream().map(Path::toString).toList();
            case "head" -> tried(() -> {
                var in = new ByteArrayInputStream(s.getBytes(StandardCharsets.ISO_8859_1));
                byte[] head = ProxyBridge.firstHead(in, ProxyBridge.authHeader("jharness:tok"));
                return new String(head, StandardCharsets.ISO_8859_1) + new String(in.readAllBytes(), StandardCharsets.ISO_8859_1);
            });
            case "words" -> List.of(ToolDefinition.envNameAllowed(s), ToolDefinition.EXECUTABLE.matcher(s).matches(), ToolDefinition.REFUSED.contains(s),
                    tried(() -> { ProcessRunner.checkEnv(Map.of(s, "x")); return "ok"; }),
                    ProcessRunner.proxyRefused(s, 4321), ChildSandbox.keychainMentioned(ChildSandbox.Mechanism.SEATBELT, s));
            case "lines" -> new NameChecks(n -> n.contains("a"), System.nanoTime() + (1L << 50), q.get("looks").asInt())
                    .lines(s, q.get("cutStart").asBoolean(), q.get("cutEnd").asBoolean(), l -> null);
            default -> throw new IllegalArgumentException(q.toString());
        };
    }

    static Object lines(JsonNode q) {
        var c = new NameChecks(n -> n.contains("a"), System.nanoTime() + (1L << 50), q.get("looks").asInt());
        return c.lines(q.get("text").asText(), q.get("cutStart").asBoolean(), q.get("cutEnd").asBoolean(), l -> !c.fits(l) || c.test(l) ? null : "<" + l + ">");
    }

    static Object spellings(JsonNode q) {
        var o = new OtherSpellings();
        strings(q.get("added")).forEach(a -> o.added(a.getBytes(StandardCharsets.UTF_8)));
        strings(q.get("entries")).forEach(a -> o.entry(a.getBytes(StandardCharsets.UTF_8)));
        strings(q.get("changed")).forEach(a -> o.changed(a.getBytes(StandardCharsets.UTF_8)));
        strings(q.get("added")).forEach(a -> o.replacing(a.getBytes(StandardCharsets.UTF_8)));
        var l = o.lost(path(q.get("top")), (a, b) -> dev.jharness.security.Spelling.same(a.toString(), b.toString()));
        return List.of(o.isEmpty(), o.meets(), o.nothingAtRisk(), l == null ? "" : l.entry() + "|" + l.place() + "|" + l.by() + "|" + l.project());
    }

    static Object found(JsonNode q) {
        return tried(() -> Executables.resolve(q.get("name").asText(), q.get("path").asText(), path(q.get("workspace")))
                .map(e -> e.path() + " " + e.launchPath() + " " + e.searchDir())
                .orElse("none"));
    }

    public static void main(String[] args) throws Exception {
        JsonNode in = JSON.readTree(Path.of(args[0]).toFile());
        try (BufferedWriter out = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            for (JsonNode q : in) {
                Object a = tried(() -> switch (q.get("kind").asText()) {
                    case "run" -> run(q);
                    case "lines" -> lines(q);
                    case "spellings" -> spellings(q);
                    case "found" -> found(q);
                    default -> text(q);
                });
                out.write(JSON.writeValueAsString(a) + "\n");
            }
        }
    }
}
