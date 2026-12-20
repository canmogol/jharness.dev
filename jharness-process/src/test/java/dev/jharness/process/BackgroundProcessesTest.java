package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Timeouts;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ToolDefinition.Source;
import dev.jharness.security.Workspace;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 092: background processes, in the real OS sandbox. */
class BackgroundProcessesTest {

    /** The folder of the test classes, which is all {@link Ticker} needs. */
    static String classes() {
        try {
            return Path.of(Ticker.class
                            .getProtectionDomain()
                            .getCodeSource()
                            .getLocation()
                            .toURI())
                    .toString();
        } catch (java.net.URISyntaxException e) {
            throw new IllegalStateException(e);
        }
    }

    /** A tool whose operations print and keep running, end with an error, or print a lot: {@link Ticker} on this JVM. */
    static String definition() {
        return definition(0);
    }

    /** With a {@code listen} operation that serves {@code port} (spec 093), when it isn't 0. */
    static String definition(int port) {
        String cp = Json.write(com.fasterxml.jackson.databind.node.TextNode.valueOf(classes()));
        String run = "\"-cp\", " + cp + ", \"dev.jharness.process.Ticker\", ";
        return """
                {
                  "description": "A ticker for tests",
                  "executable": "java",
                  "proxy": "env",
                  "operations": {
                    "serve": {"args": [RUN"serve"]},
                    "fail": {"args": [RUN"fail"]},
                    "chatty": {"args": [RUN"chatty"]}LISTEN
                  },
                  "fields": {}
                }
                """.replace("RUN", run).replace(
                "LISTEN",
                port == 0
                        ? ""
                        : ",\n\"listen\": {\"args\": [" + run + "\"listen\", \"" + port + "\"], \"serves\": " + port
                                + "}");
    }

    @TempDir
    Path tmp;

    Path root;
    TestProxy net;
    BuildOperations ops;
    EventBus bus;
    final List<Event> events = new ArrayList<>();
    final List<String> exited = new ArrayList<>();

    int port;

    static int freePort() throws Exception {
        try (var s = new java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) {
            return s.getLocalPort();
        }
    }

    @BeforeEach
    void setUp() throws Exception {
        port = freePort();
        root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        bus = new EventBus("s-bg");
        bus.subscribe(e -> {
            synchronized (events) {
                events.add(e);
            }
        });
        net = new TestProxy(root, bus, tmp);
        assumeTrue(net.sandbox.available(), "no OS sandbox here: " + net.sandbox.reason());
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
        ToolDefinition d = ToolDefinition.parse("ticker", definition(port), Source.USER, "ticker.json", "h");
        Path java = Path.of(ProcessHandle.current().info().command().orElseThrow());
        ops = new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.of(Map.of("ticker", d)),
                Map.of("ticker", new Executable("java", java)),
                Files.createDirectories(tmp.resolve("home")),
                null,
                false);
        ops.useProcessLimits(2, 10_000);
        ops.onProcessExit(p -> {
            synchronized (exited) {
                exited.add(p.id() + " " + p.process().exitCode());
            }
        });
    }

    @AfterEach
    void tearDown() throws Exception {
        if (ops != null) {
            ops.close();
        }
        if (net != null) {
            net.close();
        }
    }

    private JsonNode start(String op, String waitFor) {
        return Json.parse(ops.startBackground("ticker", Json.parseObject("{\"op\":\"" + op + "\"}"), "main", waitFor));
    }

    /**
     * Review N2 of PR #308: a foreground run counts its writable folder from before it starts until it ends, so a reload
     * meanwhile refuses a new reads entry there.
     */
    @Test
    void aForegroundRunHoldsItsWritableFolderUntilItEnds() throws Exception {
        Path sleep = Executables.resolve("sleep", tmp).map(Executable::path).orElse(null);
        assumeTrue(sleep != null, "sleep is not on PATH");
        Path home = Files.createDirectories(tmp.resolve("home3"));
        Path held = Files.createDirectories(home.resolve(".cache/held"));
        ToolDefinition d = ToolDefinition.parse(
                "holder",
                "{\"executable\": \"sleep\", \"proxy\": \"none\", \"writable\": [\"~/.cache/held\"],"
                        + " \"operations\": {\"run\": {\"args\": [\"3\"]}}}",
                Source.USER,
                "holder.json",
                "h");
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
        BuildOperations o = new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.of(Map.of("holder", d)),
                Map.of("holder", new Executable("sleep", sleep)),
                home,
                null,
                false);
        try {
            var run = java.util.concurrent.CompletableFuture.supplyAsync(
                    () -> o.run("holder", Json.parseObject("{\"op\":\"run\"}")));
            Await.until(
                    "the run's folder to be held",
                    java.time.Duration.ofSeconds(10),
                    () -> o.runningWrites().stream()
                            .anyMatch(w -> Path.of(w.folder())
                                    .endsWith(held.getParent().getFileName().resolve("held"))));
            assertEquals(0, run.get().exitCode());
            assertEquals(List.of(), o.runningWrites(), "released when it ends");
        } finally {
            o.close();
        }
    }

    /**
     * Review P2 of PR #308: a run prepared from a tool file that a reload replaces before the run holds its folders is
     * refused, so the reload's re-check after the swap counts every run that goes ahead.
     */
    @Test
    void aRunPreparedFromReplacedDefinitionsIsRefused() throws Exception {
        Path sleep = Executables.resolve("sleep", tmp).map(Executable::path).orElse(null);
        assumeTrue(sleep != null, "sleep is not on PATH");
        Path home = Files.createDirectories(tmp.resolve("home4"));
        Files.createDirectories(home.resolve(".cache/held"));
        String json =
                "{\"executable\": \"sleep\", \"proxy\": \"none\", \"writable\": [\"~/.cache/held\"], \"operations\": {\"run\": {\"args\": [\"0\"]}}}";
        ToolDefinition old = ToolDefinition.parse("holder", json, Source.USER, "holder.json", "h1");
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
        BuildOperations o = new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.of(Map.of("holder", old)),
                Map.of("holder", new Executable("sleep", sleep)),
                home,
                null,
                false);
        try {
            List<ToolDefinition> later = new ArrayList<>();
            for (int i = 2; i < 6; i++) {
                later.add(ToolDefinition.parse("holder", json, Source.USER, "holder.json", "h" + i));
            }
            var n = new java.util.concurrent.atomic.AtomicInteger();
            o.afterPrepare(() -> o.useTools(ToolDefinitions.of(Map.of("holder", later.get(n.getAndIncrement())))));
            OperationException e =
                    assertThrows(OperationException.class, () -> o.run("holder", Json.parseObject("{\"op\":\"run\"}")));
            assertTrue(e.getMessage().contains("changed while this run was being set up"), e.getMessage());
            OperationException b = assertThrows(
                    OperationException.class,
                    () -> o.startBackground("holder", Json.parseObject("{\"op\":\"run\"}"), "main", null));
            assertTrue(b.getMessage().contains("changed while this run was being set up"), b.getMessage());
            o.afterPrepare(null);
            assertEquals(
                    0, o.run("holder", Json.parseObject("{\"op\":\"run\"}")).exitCode(), "the new definitions run");
            assertEquals(List.of(), o.runningWrites());
        } finally {
            o.close();
        }
    }

    /**
     * Review Q1 of PR #308: a reload's check against the running children and its swap are one step: a tool the check
     * drops is never in use, not even while the check runs.
     */
    @Test
    void aToolTheReloadDropsIsNeverInUse() throws Exception {
        Path sleep = Executables.resolve("sleep", tmp).map(Executable::path).orElse(null);
        assumeTrue(sleep != null, "sleep is not on PATH");
        Path home = Files.createDirectories(tmp.resolve("home5"));
        Files.createDirectories(home.resolve(".cache/held"));
        ToolDefinition holder = ToolDefinition.parse(
                "holder",
                "{\"executable\": \"sleep\", \"proxy\": \"none\", \"writable\": [\"~/.cache/held\"],"
                        + " \"operations\": {\"run\": {\"args\": [\"3\"]}}}",
                Source.USER,
                "holder.json",
                "h");
        ToolDefinition reader = ToolDefinition.parse(
                "reader",
                "{\"executable\": \"sleep\", \"proxy\": \"none\", \"reads\": [\"~/.cache/held/token\"],"
                        + " \"operations\": {\"x\": {\"args\": [\"0\"]}}}",
                Source.USER,
                "reader.json",
                "r");
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
        BuildOperations o = new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.of(Map.of("holder", holder)),
                Map.of("holder", new Executable("sleep", sleep)),
                home,
                null,
                false);
        try {
            var run = java.util.concurrent.CompletableFuture.supplyAsync(
                    () -> o.run("holder", Json.parseObject("{\"op\":\"run\"}")));
            Await.until(
                    "the run's folder to be held",
                    java.time.Duration.ofSeconds(10),
                    () -> !o.runningWrites().isEmpty());
            ToolDefinitions next = ToolDefinitions.of(Map.of("holder", holder, "reader", reader));
            List<String> seen = new ArrayList<>();
            ToolDefinitions used = o.useTools(next, held -> {
                try {
                    o.definition("reader");
                    seen.add("reader in use during the check");
                } catch (OperationException e) {
                    seen.add("not yet");
                }
                return next.recheck(home, root, held);
            });
            assertEquals(List.of("not yet"), seen);
            assertFalse(used.tools().containsKey("reader"), used.errors().toString());
            assertTrue(
                    used.errors().get("reader").contains("a running holder child"),
                    used.errors().toString());
            assertThrows(OperationException.class, () -> o.definition("reader"));
            assertEquals(0, run.get().exitCode());
        } finally {
            o.close();
        }
    }

    /**
     * Review Q2 of PR #308: a running child's writable folder is placed when it starts; a link on its path changed later
     * doesn't move what a reload compares against.
     */
    @Test
    void aHeldFolderStaysWhereItWasWhenTheChildStarted() throws Exception {
        Path sleep = Executables.resolve("sleep", tmp).map(Executable::path).orElse(null);
        assumeTrue(sleep != null, "sleep is not on PATH");
        Path home = Files.createDirectories(tmp.resolve("home6"));
        Path a = Files.createDirectories(home.resolve("a"));
        Files.createDirectories(home.resolve("b"));
        Path wl = Files.createSymbolicLink(home.resolve("wl"), a);
        ToolDefinition holder = ToolDefinition.parse(
                "holder",
                "{\"executable\": \"sleep\", \"proxy\": \"none\", \"writable\": [\"~/wl\"],"
                        + " \"operations\": {\"run\": {\"args\": [\"3\"]}}}",
                Source.USER,
                "holder.json",
                "h");
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
        BuildOperations o = new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.of(Map.of("holder", holder)),
                Map.of("holder", new Executable("sleep", sleep)),
                home,
                null,
                false);
        try {
            var run = java.util.concurrent.CompletableFuture.supplyAsync(
                    () -> o.run("holder", Json.parseObject("{\"op\":\"run\"}")));
            Await.until(
                    "the run's folder to be held",
                    java.time.Duration.ofSeconds(10),
                    () -> !o.runningWrites().isEmpty());
            Files.delete(wl);
            Files.createSymbolicLink(wl, home.resolve("b"));
            Path realA = a.toRealPath();
            List<List<Path>> placed = new ArrayList<>();
            for (var w : o.runningWrites()) {
                placed.add(ToolDefinitions.forms(Path.of(w.folder())));
            }
            assertTrue(
                    placed.stream().anyMatch(f -> f != null && f.contains(realA)),
                    "still where the child writes: " + placed);
            assertEquals(0, run.get().exitCode());
        } finally {
            o.close();
        }
    }

    /** Spec 150 AC-07: with folder, a foreground and a background run start in that folder, and process.started says so. */
    @Test
    void bothRunsStartInTheFolder() throws Exception {
        String def = definition()
                .replace("\"operations\": {", "\"folder\": {},\n\"operations\": {")
                .replace(
                        "\"fail\": {\"args\": [",
                        "\"pwd\": {\"args\": [" + "\"-cp\", "
                                + Json.write(com.fasterxml.jackson.databind.node.TextNode.valueOf(classes()))
                                + ", \"dev.jharness.process.Ticker\", \"pwd\"]},\n\"fail\": {\"args\": [");
        ToolDefinition d = ToolDefinition.parse("ticker", def, Source.USER, "ticker.json", "h");
        Path java = Path.of(ProcessHandle.current().info().command().orElseThrow());
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
        BuildOperations o = new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.of(Map.of("ticker", d)),
                Map.of("ticker", new Executable("java", java)),
                Files.createDirectories(tmp.resolve("home2")),
                null,
                false);
        Path app = Files.createDirectories(root.resolve("apps/web"));
        try {
            ProcessResult fg = o.run("ticker", Json.parseObject("{\"op\":\"pwd\",\"folder\":\"apps/web\"}"));
            assertEquals(0, fg.exitCode(), fg.output());
            assertTrue(fg.output().contains("cwd " + app), fg.output());
            JsonNode bg = Json.parse(o.startBackground(
                    "ticker", Json.parseObject("{\"op\":\"pwd\",\"folder\":\"apps/web\"}"), "main", "cwd"));
            Await.until(
                    "the background run ends",
                    () -> !o.started().getFirst().process().alive());
            assertTrue(o.processOutput(bg.get("id").asText(), 0L).contains("cwd " + app), bg.toString());
            ProcessResult top = o.run("ticker", Json.parseObject("{\"op\":\"pwd\"}"));
            assertTrue(top.output().contains("cwd " + root + "\n"), top.output());
        } finally {
            o.close();
        }
        List<String> cwds;
        synchronized (events) {
            cwds = events.stream()
                    .filter(e -> e.type().equals("process.started"))
                    .map(e -> e.body().path("cwd").asText())
                    .toList();
        }
        assertEquals(List.of("apps/web", "apps/web", "."), cwds);
    }

    @Test
    void itRunsOnWaitsForItsTextAndStops() throws Exception {
        JsonNode p = start("serve", "ready");
        assertEquals("p1", p.get("id").asText());
        assertEquals("running", p.get("status").asText());
        assertTrue(p.get("matched").asBoolean(), p.toString());
        assertTrue(p.get("output").asText().contains("starting\nready on"), p.toString());
        assertFalse(p.get("output").asText().contains(net.password()), "the proxy password is hidden: " + p);
        assertTrue(p.get("output").asText().contains("***"), p.toString());

        JsonNode list = Json.parse(ops.processesJson());
        assertEquals(1, list.size());
        assertEquals("serve", list.get(0).get("op").asText(), list.toString());
        assertEquals("ticker", list.get(0).get("tool").asText());

        JsonNode out = Json.parse(ops.processOutput("p1", 9L));
        assertEquals(9, out.get("from").asInt());
        assertTrue(out.get("output").asText().startsWith("ready"), out.toString());
        assertEquals(out.get("outputChars").asLong(), out.get("next").asLong());

        JsonNode stopped = Json.parse(ops.stopProcess("p1"));
        assertEquals("stopped", stopped.get("status").asText());
        assertEquals(-1, stopped.get("exitCode").asInt());
        assertTrue(exited.isEmpty(), "a stopped process isn't reported as ended by itself: " + exited);
        synchronized (events) {
            assertTrue(
                    events.stream()
                            .anyMatch(e -> e.type().equals("process.started")
                                    && e.body().path("background").asBoolean()
                                    && e.body().path("process").asText().equals("p1")),
                    events.toString());
            assertTrue(
                    events.stream()
                            .anyMatch(e -> e.type().equals("process.completed")
                                    && e.body().path("process").asText().equals("p1")
                                    && e.body().path("stopped").asBoolean()),
                    events.toString());
        }
    }

    private static String fetch(int port) {
        try (var c = new java.net.Socket()) {
            c.connect(new java.net.InetSocketAddress(java.net.InetAddress.getLoopbackAddress(), port), 2000);
            c.setSoTimeout(5000);
            return new String(c.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        } catch (java.io.IOException e) {
            return "failed: " + e.getMessage();
        }
    }

    /** Spec 093 AC-02, AC-03: a server in the sandbox answers on this computer's port, and the port closes with it. */
    @Test
    void aServedPortReachesTheServer() throws Exception {
        JsonNode p = start("listen", "listening");
        assertTrue(p.get("matched").asBoolean(), p.toString());
        assertEquals(port, p.get("serves").asInt(), p.toString());
        assertEquals("http://localhost:" + port, p.get("url").asText());
        assertEquals("hello from the sandbox\n", fetch(port));
        assertEquals("hello from the sandbox\n", fetch(port), "every connection");
        assertTrue(ops.serving("ticker", Json.parseObject("{\"op\":\"listen\"}"))
                .startsWith("serving http://localhost:" + port));
        assertNull(ops.serving("ticker", Json.parseObject("{\"op\":\"serve\"}")));
        synchronized (events) {
            assertTrue(
                    events.stream()
                            .anyMatch(e -> e.type().equals("process.started")
                                    && e.body().path("serves").asInt() == port),
                    events.toString());
        }
        String taken = assertThrows(OperationException.class, () -> start("listen", null))
                .getMessage();
        assertTrue(taken.startsWith("port " + port + " on this computer is in use"), taken);
        assertEquals(1, ops.started().size(), "nothing started for the taken port");
        ops.stopProcess("p1");
        assertTrue(fetch(port).startsWith("failed"), "the port closes with the process");
        JsonNode again = start("listen", "listening");
        assertEquals("hello from the sandbox\n", fetch(port), "a new start can serve it again: " + again);
    }

    @Test
    void anEndIsReportedAndWaitingStopsThere() throws Exception {
        JsonNode p = start("fail", "never printed");
        assertFalse(p.get("matched").asBoolean(), "it ended before the text: " + p);
        Await.until("the exit to be seen", () -> !exited.isEmpty());
        assertEquals(List.of("p1 3"), exited);
        JsonNode list = Json.parse(ops.processesJson());
        assertEquals("exited", list.get(0).get("status").asText());
        assertEquals(3, list.get(0).get("exitCode").asInt());
        assertTrue(
                Json.parse(ops.processOutput("p1", null)).get("output").asText().contains("broken"));
    }

    @Test
    void outputKeepsTheLatestAndSaysWhatWasSkipped() throws Exception {
        start("chatty", "line 2999");
        JsonNode all = Json.parse(ops.processOutput("p1", 0L));
        assertTrue(all.get("skipped").asLong() > 0, "only the last 10,000 characters are kept: " + all.get("skipped"));
        assertTrue(all.get("output").asText().length() <= 15_000);
        JsonNode last = Json.parse(ops.processOutput("p1", null));
        assertTrue(
                last.get("output").asText().endsWith("line 2999\n"),
                last.get("output").asText());
        assertEquals(
                "\"from\" must be from 0 to " + last.get("outputChars").asLong() + ", the characters printed so far",
                assertThrows(OperationException.class, () -> ops.processOutput("p1", 1_000_000L))
                        .getMessage());
    }

    @Test
    void theLimitAndTheSessionsEnd() throws Exception {
        start("serve", null);
        start("serve", null);
        assertTrue(assertThrows(OperationException.class, () -> start("serve", null))
                .getMessage()
                .startsWith("2 background processes are running, the most allowed (processes.max)"));
        assertEquals(
                "no background process p9 (known: p1, p2)",
                assertThrows(OperationException.class, () -> ops.stopProcess("p9"))
                        .getMessage());
        ops.close();
        assertTrue(ops.started().stream().noneMatch(x -> x.process().alive()), "the session's end stops them");
        assertEquals(
                "the session is ending",
                assertThrows(OperationException.class, () -> start("serve", null))
                        .getMessage());
        ops.useProcessLimits(0, 10_000);
    }
}
