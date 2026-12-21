package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.Executables;
import dev.jharness.security.PermissionGate;
import dev.jharness.testing.Await;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 092: background processes through the agent's api, in a real session. */
class BackgroundProcessApiTest {

    @TempDir
    Path tmp;

    ReplayProvider replay;

    static final String TICKER = """
            public class Ticker {
                public static void main(String[] args) throws Exception {
                    if (args[0].equals("listen")) {
                        try (var server = new java.net.ServerSocket(Integer.parseInt(args[1]))) {
                            System.out.println("listening");
                            System.out.flush();
                            while (true) {
                                try (var c = server.accept()) {
                                    c.getOutputStream().write("hi\\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));
                                }
                            }
                        }
                    }
                    if (args[0].equals("fail")) {
                        System.out.println("broken");
                        System.exit(3);
                    }
                    System.out.println("starting");
                    System.out.flush();
                    Thread.sleep(200); // real time: the child program prints "ready" a while after "starting"
                    System.out.println("ready");
                    System.out.flush();
                    Thread.sleep(60_000); // real time: the child program keeps running until stopped
                }
            }
            """;

    private Path workspace() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("Ticker.java"), TICKER);
        Files.createDirectories(ws.resolve(".jharness/tools"));
        // Java's single-file launcher runs Ticker.java: a program that keeps running, as a dev server does.
        String src = ws.toRealPath().resolve("Ticker.java").toString();
        Files.writeString(ws.resolve(".jharness/tools/ticker.json"), """
                {"description": "a ticker", "executable": "java", "proxy": "none",
                 "operations": {"serve": {"args": ["SRC", "serve"]}, "fail": {"args": ["SRC", "fail"]}}}
                """.replace("SRC", src));
        return ws;
    }

    private String resultOf(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    @Test
    void theAgentStartsReadsAndStopsAProcessAndIsToldWhenOneEnds() throws Exception {
        Path ws = workspace();
        assumeTrue(Executables.resolve("java", tmp).isPresent(), "java is not on PATH");
        Path log;
        try (Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(
                        List.of(
                                js(
                                        "const p = JSON.parse(api.tool('ticker', {op: 'serve', background: true, waitFor: 'ready', timeoutMs: 60000}));\n"
                                                + "[p.id, p.status, p.matched, p.output.trim()].join(' ')"),
                                js(
                                        "const l = JSON.parse(api.processes()); const o = JSON.parse(api.processOutput({id: 'p1', from: 0}));\n"
                                                + "[l.length, l[0].op, o.output.includes('ready'), o.next === o.outputChars, JSON.parse(api.stopProcess('p1')).status].join(' ')"),
                                js(
                                        "const out = [];\nfor (const f of [() => api.tool('ticker', {op: 'serve', waitFor: 'x'}), () => api.processOutput({id: 'p1', lines: 3}),\n"
                                                + "    () => api.processOutput('p9'), () => api.tool('ticker', {op: 'serve', background: 'yes'})]) {\n"
                                                + "  try { out.push(f()); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                                js("api.tool('ticker', {op: 'fail', background: true});\n'started'"),
                                "first turn done",
                                "done"),
                        bus,
                        turns))) {
            assumeTrue(s.backgroundProcesses() != null);
            java.util.Set<String> ended = java.util.concurrent.ConcurrentHashMap.newKeySet();
            s.bus().subscribe(e -> {
                if (e.type().equals("process.completed")) {
                    ended.add(e.body().path("process").asText());
                }
            });
            s.loop().turn("go", d -> {});
            // The failing ticker ends when it ends: Java's launcher compiles it first, which takes a while on a busy
            // machine.
            Await.until("p2 to end", Duration.ofSeconds(60), () -> ended.contains("p2"));
            s.loop().turn("again", d -> {});
            Await.until(
                    "every background process to end",
                    () -> s.backgroundProcesses().stream()
                            .noneMatch(p -> p.process().alive()));
            log = s.logPath();
        }
        assumeTrue(!resultOf(1).contains("no OS sandbox"), resultOf(1));
        assertTrue(resultOf(1).contains("p1 running true starting\nready"), resultOf(1));
        assertTrue(resultOf(2).contains("1 serve true true stopped"), resultOf(2));
        String bad = resultOf(3);
        assertTrue(
                bad.contains("\"waitFor\" goes with background: true")
                        && bad.contains("unknown field \"lines\"; expected id, from")
                        && bad.contains("no background process p9 (known: p1)")
                        && bad.contains("\"background\" must be true or false"),
                bad);
        // The next model request after p2 ended carries the notice: the second turn's first one.
        String told = replay.requests().get(5).messages().stream()
                .map(m -> m.content())
                .collect(java.util.stream.Collectors.joining("\n"));
        assertTrue(
                told.contains("[Background process p2 (ticker fail")
                        && told.contains("ended by itself with exit code 3; "
                                + "api.processOutput({id: \"p2\"}) shows its output.]"),
                told);
        List<JsonNode> events = SessionLog.read(log);
        assertTrue(
                events.stream()
                        .anyMatch(e -> e.get("type").asText().equals("process.completed")
                                && e.path("process").asText().equals("p2")
                                && e.get("exitCode").asInt() == 3),
                "the end is logged");
        assertTrue(
                events.stream()
                                .anyMatch(e -> e.get("type").asText().equals("permission.decided")
                                        && e.path("summary").asText().contains("in the background"))
                        || events.stream().anyMatch(e -> e.toString().contains("in the background")),
                "asked like a tool run, saying it keeps running");
    }

    /** This JVM's descendants running the ticker, sandbox wrappers included. */
    private static List<ProcessHandle> tickers() {
        return ProcessHandle.current()
                .descendants()
                .filter(ProcessHandle::isAlive)
                .filter(h -> h.info().commandLine().orElse("").contains("Ticker.java"))
                .toList();
    }

    /** Spec 103, AC-10: Esc stops a process the block is waiting on, with its children, and the log says it was stopped. */
    @Test
    void escStopsTheProcessTheBlockWaitsOn() throws Exception {
        Path ws = workspace();
        assumeTrue(Executables.resolve("java", tmp).isPresent(), "java is not on PATH");
        Path log;
        try (Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(
                        List.of(js("api.tool('ticker', {op: 'serve', timeoutMs: 60000})"), "after"), bus, turns))) {
            java.util.Set<String> seen = java.util.concurrent.ConcurrentHashMap.newKeySet();
            s.bus().subscribe(e -> seen.add(e.type()));
            var turn = java.util.concurrent.CompletableFuture.supplyAsync(
                    () -> s.loop().turn("go", d -> {}));
            Await.until("the process to start", () -> seen.contains("process.started"));
            Await.until("the ticker to run", () -> !tickers().isEmpty());
            long t0 = System.nanoTime();
            s.loop().interrupt();
            TurnResult r = turn.get(10, java.util.concurrent.TimeUnit.SECONDS);
            assertEquals("interrupted", r.stopReason());
            Await.until(
                    "the ticker and its children to be gone",
                    java.time.Duration.ofSeconds(5),
                    () -> tickers().isEmpty());
            assertTrue(System.nanoTime() - t0 < 6_000_000_000L, "stopping took too long");
            log = s.logPath();
        }
        List<JsonNode> logged = SessionLog.read(log);
        assertTrue(
                logged.stream()
                        .anyMatch(e -> e.get("type").asText().equals("process.completed")
                                && e.path("cancelled").asBoolean(false)),
                "the stopped process is logged as cancelled: "
                        + logged.stream().map(e -> e.get("type").asText()).toList());
    }

    /** Spec 103, AC-10: background processes outlive Esc by design; closing the session stops them. */
    @Test
    void closingTheSessionStopsBackgroundProcesses() throws Exception {
        Path ws = workspace();
        assumeTrue(Executables.resolve("java", tmp).isPresent(), "java is not on PATH");
        try (Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(
                        List.of(
                                js(
                                        "JSON.parse(api.tool('ticker', {op: 'serve', background: true, waitFor: 'ready', timeoutMs: 60000})).status"),
                                "started"),
                        bus,
                        turns))) {
            assumeTrue(s.backgroundProcesses() != null);
            s.loop().turn("go", d -> {});
            assumeTrue(!resultOf(1).contains("no OS sandbox"), resultOf(1));
            assertTrue(resultOf(1).contains("running"), resultOf(1));
            assertTrue(!tickers().isEmpty(), "the ticker runs after the turn");
        }
        Await.until(
                "background processes to stop with the session",
                java.time.Duration.ofSeconds(5),
                () -> tickers().isEmpty());
    }

    /** Spec 093 AC-02: the question names the URL, and the server answers there. */
    @Test
    void aServerTheUserCanOpen() throws Exception {
        Path ws = workspace();
        assumeTrue(Executables.resolve("java", tmp).isPresent(), "java is not on PATH");
        int port;
        try (var free = new java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) {
            port = free.getLocalPort();
        }
        // serves is for the user's own definitions only.
        Path tools = Files.createDirectories(tmp.resolve("home/.jharness/tools"));
        Files.writeString(tools.resolve("web.json"), """
                {"description": "a web server", "executable": "java", "proxy": "none",
                 "operations": {"run": {"args": ["SRC", "listen", "PORT"], "serves": PORT}}}
                """.replace(
                        "SRC", ws.toRealPath().resolve("Ticker.java").toString())
                .replace("PORT", Integer.toString(port)));
        Path log;
        try (Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(
                        List.of(
                                js(
                                        "const p = JSON.parse(api.tool('web', {op: 'run', background: true, waitFor: 'listening', timeoutMs: 60000}));\n"
                                                + "[p.status, p.matched, p.serves, p.url].join(' ')"),
                                "done"),
                        bus,
                        turns))) {
            s.loop().turn("go", d -> {});
            assumeTrue(!resultOf(1).contains("no OS sandbox"), resultOf(1));
            assertTrue(resultOf(1).contains("running true " + port + " http://localhost:" + port), resultOf(1));
            try (var c = new java.net.Socket(java.net.InetAddress.getLoopbackAddress(), port)) {
                c.setSoTimeout(5000);
                assertEquals("hi\n", new String(c.getInputStream().readAllBytes(), StandardCharsets.UTF_8));
            }
            log = s.logPath();
        }
        assertTrue(
                SessionLog.read(log).stream()
                        .anyMatch(e -> e.toString().contains("in the background, serving http://localhost:" + port)),
                "the question names the URL");
    }

    /** Spec 096 AC-03: the agent picks the port within the field's range; the server listens there and the user reaches it. */
    @Test
    void aServerOnThePortTheAgentChose() throws Exception {
        Path ws = workspace();
        assumeTrue(Executables.resolve("java", tmp).isPresent(), "java is not on PATH");
        int port;
        try (var free = new java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) {
            port = free.getLocalPort();
        }
        Path tools = Files.createDirectories(tmp.resolve("home/.jharness/tools"));
        Files.writeString(tools.resolve("web.json"), """
                {"description": "a web server", "executable": "java", "proxy": "none",
                 "operations": {"run": {"args": ["SRC", "listen", "{port}"], "serves": "port"}},
                 "fields": {"port": {"type": "integer", "min": 1024, "max": 65535, "default": 1024}}}
                """.replace(
                        "SRC", ws.toRealPath().resolve("Ticker.java").toString()));
        try (Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(
                        List.of(
                                js(
                                        "const p = JSON.parse(api.tool('web', {op: 'run', port: PORT, background: true, waitFor: 'listening', timeoutMs: 60000}));\n"
                                                        .replace("PORT", Integer.toString(port))
                                                + "[p.status, p.matched, p.serves, p.url].join(' ')"),
                                "done"),
                        bus,
                        turns))) {
            s.loop().turn("go", d -> {});
            assumeTrue(!resultOf(1).contains("no OS sandbox"), resultOf(1));
            assertTrue(resultOf(1).contains("running true " + port + " http://localhost:" + port), resultOf(1));
            try (var c = new java.net.Socket(java.net.InetAddress.getLoopbackAddress(), port)) {
                c.setSoTimeout(5000);
                assertEquals("hi\n", new String(c.getInputStream().readAllBytes(), StandardCharsets.UTF_8));
            }
        }
    }

    @Test
    void theSessionsEndStopsThem() throws Exception {
        Path ws = workspace();
        assumeTrue(Executables.resolve("java", tmp).isPresent(), "java is not on PATH");
        Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(
                        List.of(
                                js(
                                        "JSON.parse(api.tool('ticker', {op: 'serve', background: true, waitFor: 'ready', timeoutMs: 60000})).status"),
                                "done"),
                        bus,
                        turns));
        s.loop().turn("go", d -> {});
        assumeTrue(resultOf(1).contains("running"), resultOf(1));
        var p = s.backgroundProcesses().getFirst();
        assertTrue(p.process().alive());
        s.close();
        assertFalse(p.process().alive(), "closing the session stops it");
        assertEquals("stopped", p.status());
    }

    /**
     * Review L2 of PR #308: a background process keeps the folder its tool file let it write after an {@code /extensions}
     * reload removes that file, so a new tool whose {@code reads} lies there isn't loaded until the process ends.
     */
    @Test
    void aRunningProcesssWritableFolderRefusesANewReadsEntryThere() throws Exception {
        assumeTrue(Executables.resolve("sleep", tmp).isPresent(), "sleep is not on PATH");
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path tools = Files.createDirectories(home.resolve(".jharness/tools"));
        Files.createDirectories(home.resolve(".cache/held"));
        Files.writeString(tools.resolve("holder.json"), """
                {"description": "holds a folder", "executable": "sleep", "proxy": "none", "writable": ["~/.cache/held"],
                 "operations": {"run": {"args": ["30"]}}}
                """);
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(
                        List.of(js("JSON.parse(api.tool('holder', {op: 'run', background: true})).status"), "done"),
                        bus,
                        turns))) {
            assumeTrue(s.backgroundProcesses() != null);
            s.loop().turn("go", d -> {});
            assertTrue(resultOf(1).contains("running"), resultOf(1));
            Files.delete(tools.resolve("holder.json"));
            Files.writeString(tools.resolve("reader.json"), """
                    {"description": "reads a token", "executable": "sleep", "proxy": "none", "reads": ["~/.cache/held/token"],
                     "operations": {"x": {"args": ["1"]}}}
                    """);
            s.reloadExtensions("terminal");
            assertTrue(s.awaitReload(Duration.ofSeconds(60)));
            assertFalse(s.tools().tools().containsKey("reader"), "refused while p1 runs");
            assertTrue(
                    s.tools()
                            .errors()
                            .getOrDefault("reader", "")
                            .contains("which the background process p1 (holder) may write"),
                    s.tools().errors().toString());
        }
    }
}
