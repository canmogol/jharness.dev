package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Settings;
import dev.jharness.events.HostClock;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import dev.jharness.testing.SimClock;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 128 (D-167), AC-02, AC-03, AC-09, AC-15 and AC-17: how plugins are run, fed, capped and turned off. */
class PluginRunnerTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    ReplayProvider replay;
    List<JsonNode> events;

    Path plugin(String name, String manifest, String code) throws Exception {
        Path d = Files.createDirectories(tmp.resolve("home/.jharness/plugins/" + name));
        Files.writeString(d.resolve("plugin.json"), manifest);
        Files.writeString(d.resolve("plugin.js"), code);
        return d;
    }

    interface During {
        void run(Session s) throws Exception;
    }

    void session(String settings, int turns, During during) throws Exception {
        session(settings, turns, HostClock.SYSTEM, during);
    }

    /** @param clock the session's clock (spec 183): a simulated one holds every display back until the test moves time */
    void session(String settings, int turns, HostClock clock, During during) throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("a.txt"), "old");
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE)
                        .plugins(true)
                        .clock(clock),
                (bus, tc) ->
                        replay = ReplayProvider.ofReplies(java.util.Collections.nCopies(turns, "done"), bus, tc))) {
            for (int i = 0; i < turns; i++) {
                s.loop().turn("go " + i, d -> {});
            }
            settle(s, clock);
            during.run(s);
            settle(s, clock);
            log = s.logPath();
        }
        events = SessionLog.read(log);
    }

    /**
     * Waits until every plugin ran what it was given and showed its display. On a simulated clock a display within the
     * gap waits for time to move, so time moves a gap at a time whenever every plugin thread waits on the clock.
     */
    static void settle(Session s, HostClock clock) throws InterruptedException {
        PluginRunner r = s.pluginRunner();
        if (r == null) {
            return;
        }
        if (!(clock instanceof SimClock sim)) {
            assertTrue(r.awaitIdle(Duration.ofSeconds(30)));
            return;
        }
        Thread[] threads = r.threads().toArray(Thread[]::new);
        Await.until("the plugins to settle, " + sim.describe(), () -> {
            if (r.idle()) {
                return true;
            }
            sim.awaitQuiet(() -> waitsOnlyForTime(r, sim), threads);
            if (!r.idle()) {
                sim.advance(Duration.ofMillis(PluginRunner.DISPLAY_GAP_MS));
            }
            return false;
        });
    }

    /**
     * Whether no plugin has work it could start now: nothing running, and nothing its loop would pick up without time
     * moving (init, an action, events past their interval, a display past its gap). A thread seen waiting on the clock
     * while this holds has nothing on its way to it.
     */
    static boolean waitsOnlyForTime(PluginRunner r, SimClock clock) {
        long now = clock.millis();
        for (PluginRunner.P p : plugins(r).values()) {
            synchronized (p.lock) {
                boolean runnable = p.running
                        || p.pendingDisplay != null && now >= p.displayDueAt
                        || p.on && (p.pendingInit || !p.actions.isEmpty() || !p.queue.isEmpty() && now >= p.nextRunAt);
                if (runnable) {
                    return false;
                }
            }
        }
        return true;
    }

    @SuppressWarnings("unchecked")
    static Map<String, PluginRunner.P> plugins(PluginRunner r) {
        try {
            java.lang.reflect.Field f = PluginRunner.class.getDeclaredField("plugins");
            f.setAccessible(true);
            return (Map<String, PluginRunner.P>) f.get(r);
        } catch (ReflectiveOperationException e) {
            throw new LinkageError("PluginRunner.plugins", e);
        }
    }

    List<JsonNode> of(String type) {
        return events.stream().filter(e -> e.get("type").asText().equals(type)).toList();
    }

    JsonNode lastDisplay(String name) {
        List<JsonNode> d = of("plugins.display").stream()
                .filter(e -> e.get("plugin").asText().equals(name))
                .toList();
        assertFalse(d.isEmpty(), "no display; failures: " + of("plugins.failed"));
        return d.getLast();
    }

    @Test
    void itGetsTheEventsItNamedNeverChunksOrPluginsEvents() throws Exception {
        plugin("seen", "{\"description\": \"x\", \"events\": [\"*\"]}", """
                function onEvents(events, state) {
                  const s = state || {types: []};
                  for (const e of events) if (!s.types.includes(e.type)) s.types.push(e.type);
                  return {state: s, display: {line: s.types.join(' ').slice(0, 200), rows: s.types.slice(0, 20)}, emit: [{type: 'plugin.seen.tick'}]};
                }
                """);
        plugin("turns", "{\"description\": \"x\", \"events\": [\"turn.*\"]}", """
                function onEvents(events, state) {
                  const n = (state || 0) + events.length;
                  return {state: n, display: {line: 'events ' + n, rows: events.map(e => e.type)}};
                }
                """);
        session("{}", 2, s -> {});
        List<String> types = new java.util.ArrayList<>();
        lastDisplay("seen").get("rows").forEach(r -> types.add(r.get("text").asText()));
        assertTrue(types.contains("turn.started") && types.contains("model.completed"), types.toString());
        assertTrue(
                types.stream()
                        .noneMatch(t ->
                                t.startsWith("plugin") || t.equals("model.delta") || t.equals("model.thinking_delta")),
                types.toString());
        lastDisplay("turns")
                .get("rows")
                .forEach(r -> assertTrue(r.get("text").asText().startsWith("turn."), r.toString()));
        assertEquals("events 4", lastDisplay("turns").get("line").asText(), "state carried from run to run");
        assertTrue(of("plugins.ran").stream()
                .allMatch(e -> e.get("outcome").asText().equals("ok")));
        JsonNode loaded = of("plugins.loaded").getFirst();
        assertEquals(2, loaded.get("plugins").size());
        assertEquals(
                "[\"onEvents\"]", loaded.get("plugins").get(0).get("functions").toString());
    }

    @Test
    void longEventsAreCutAndMarked() {
        ObjectNode e = Json.object()
                .put("type", "file.changed")
                .put("diff", "x".repeat(40_000))
                .put("path", "a.txt");
        ObjectNode c = PluginRunner.cut(e);
        assertTrue(Json.write(c).length() <= PluginRunner.MAX_EVENT_BYTES);
        assertTrue(c.get("truncated").asBoolean());
        assertEquals("a.txt", c.get("path").asText());
        assertTrue(c.get("diff").asText().endsWith("…"));
    }

    @Test
    void initRunsFirstAndActionsRunOnAction() throws Exception {
        plugin("act", "{\"description\": \"x\", \"events\": [\"turn.completed\"]}", """
                function init(ctx) { return {state: {n: 0, name: ctx.name, scope: ctx.scope}, display: {line: 'ready ' + ctx.name}, actions: [{id: 'bump', label: 'Bump'}]}; }
                function onEvents(events, state) { return {state: state, display: {line: 'turns ' + state.n}}; }
                function onAction(id, state) { state.n++; return {state: state, display: {line: id + ' ' + state.n + ' ' + state.scope}}; }
                """);
        // Spec 183: on a simulated clock, so the action's display waits for the gap until the test moves time.
        session("{}", 1, new SimClock(), s -> assertNull(s.pluginAction("act", "bump", "terminal")));
        assertEquals("bump 1 user", lastDisplay("act").get("line").asText());
        assertEquals("ready act", of("plugins.display").getFirst().get("line").asText());
        assertEquals("queued", of("plugins.action").getFirst().get("outcome").asText());
    }

    /**
     * Spec 183 (D-219): displays are one a second, to the millisecond. On a simulated clock the action's display, made
     * just after init's, is not shown 1 ms before the gap ends and is shown when it does.
     */
    @Test
    void aDisplayWithinTheGapIsShownWhenTheGapEnds() throws Exception {
        plugin("act", "{\"description\": \"x\", \"events\": [\"turn.completed\"]}", """
                function init(ctx) { return {state: 0, display: {line: 'ready'}, actions: [{id: 'bump', label: 'Bump'}]}; }
                function onAction(id, state) { return {state: state + 1, display: {line: 'bump ' + (state + 1)}}; }
                """);
        SimClock clock = new SimClock();
        session("{}", 0, clock, s -> {
            List<String> shown = new java.util.concurrent.CopyOnWriteArrayList<>();
            List<String> ran = new java.util.concurrent.CopyOnWriteArrayList<>();
            s.bus().subscribe(e -> {
                if (e.type().equals("plugins.display")) {
                    shown.add(e.body().get("line").asText() + " at +"
                            + clock.elapsed().toMillis());
                } else if (e.type().equals("plugins.ran")) {
                    ran.add(e.body().path("entry").asText());
                }
            });
            Thread[] threads = s.pluginRunner().threads().toArray(Thread[]::new);
            long start = clock.elapsed().toMillis();
            assertNull(s.pluginAction("act", "bump", "terminal"));
            // Quiet once the action's run has ended (plugins.ran comes after its display is held back), and the thread
            // waits on the clock again.
            clock.awaitQuiet(
                    () -> ran.stream().filter("onAction"::equals).count() == 1
                            && waitsOnlyForTime(s.pluginRunner(), clock),
                    threads);
            clock.advance(Duration.ofMillis(PluginRunner.DISPLAY_GAP_MS - 1));
            // Wake the plugin's wait 1 ms before the gap ends: a second action runs, and the held display must stay
            // held.
            assertNull(s.pluginAction("act", "bump", "terminal"));
            clock.awaitQuiet(
                    () -> ran.stream().filter("onAction"::equals).count() == 2
                            && waitsOnlyForTime(s.pluginRunner(), clock),
                    threads);
            assertEquals(List.of(), shown, "shown before the gap ended");
            clock.advance(Duration.ofMillis(1));
            Await.until("the action's display", () -> !shown.isEmpty());
            assertEquals(List.of("bump 2 at +" + (start + PluginRunner.DISPLAY_GAP_MS)), shown);
        });
        assertEquals(
                List.of("ready", "bump 2"),
                of("plugins.display").stream().map(e -> e.get("line").asText()).toList());
    }

    @Test
    void aBadResultChangesNothingAndFailuresTurnItOff() throws Exception {
        plugin("bad", "{\"description\": \"x\", \"events\": [\"turn.*\"]}", """
                function onEvents(events, state) {
                  if (!state) return {state: 1, display: {line: 'good'}};
                  if (state === 1) return {state: 2, display: {line: 'x'.repeat(201)}};
                  throw new Error('boom');
                }
                """);
        session("{\"plugins\": {\"minInterval\": \"100ms\", \"failuresToDisable\": 2}}", 3, s -> {
            for (int i = 0; i < 20 && s.plugins().getFirst().status().equals("on"); i++) {
                s.loop().turn("more", d -> {});
                assertTrue(s.pluginRunner().awaitIdle(Duration.ofSeconds(30)));
            }
            assertEquals("failed", s.plugins().getFirst().status());
        });
        assertEquals("good", lastDisplay("bad").get("line").asText(), "a run that broke a cap changed nothing");
        assertTrue(of("plugins.failed").stream()
                .anyMatch(e -> e.get("reason").asText().equals("result")
                        && e.get("error").asText().contains("200")));
        JsonNode off = of("plugins.toggled").getFirst();
        assertFalse(off.get("on").asBoolean());
        assertEquals("host", off.get("by").asText());
    }

    @Test
    void aLoopIsEndedByTheCpuLimitAndTheAgentGoesOn() throws Exception {
        plugin(
                "spin",
                "{\"description\": \"x\", \"events\": [\"turn.started\"]}",
                "function onEvents() { for (;;) {} }");
        long t0 = System.nanoTime();
        session("{\"sandbox\": {\"plugin\": {\"sandbox.MaxCPUTime\": \"300ms\", \"wallClock\": \"5s\"}}}", 1, s -> {});
        assertTrue(Duration.ofNanos(System.nanoTime() - t0).toSeconds() < 30);
        assertEquals(
                "done",
                of("turn.completed").getFirst().get("stopReason").asText(),
                "the agent never waited for the plugin");
        assertEquals("limit", of("plugins.failed").getFirst().get("reason").asText());
    }

    @Test
    void callAndEventLimitsAreRecorded() throws Exception {
        plugin("busy", "{\"description\": \"x\", \"events\": [\"turn.completed\"], \"tools\": [\"readFile\"]}", """
                function onEvents(events, state) {
                  let n = 0;
                  for (let i = 0; i < 5; i++) { try { api.readFile('a.txt'); n++; } catch (e) {} }
                  return {display: {line: 'read ' + n}, emit: [{type: 'plugin.busy.a'}, {type: 'plugin.busy.b'}, {type: 'plugin.busy.c'}]};
                }
                """);
        session("{\"plugins\": {\"apiCallsPerRun\": 2, \"eventsPerMinute\": 1}}", 1, s -> {});
        assertEquals("read 2", lastDisplay("busy").get("line").asText());
        assertEquals(1, of("plugin.busy.a").size());
        assertTrue(of("plugin.busy.b").isEmpty() && of("plugin.busy.c").isEmpty());
        List<String> limits =
                of("plugins.limited").stream().map(e -> e.get("limit").asText()).toList();
        assertTrue(limits.contains("apiCallsPerRun") && limits.contains("eventsPerMinute"), limits.toString());
    }

    @Test
    void offStopsItsRunsAndOnRunsInitAgain() throws Exception {
        plugin("tog", "{\"description\": \"x\", \"events\": [\"turn.completed\"]}", """
                function init() { return {state: 0}; }
                function onEvents(events, state) { return {state: state + 1, display: {line: 'runs ' + (state + 1)}}; }
                """);
        session("{}", 1, s -> {
            s.pluginToggle("tog", false, "terminal");
            s.loop().turn("while off", d -> {});
            assertTrue(s.pluginRunner().awaitIdle(Duration.ofSeconds(30)));
            assertEquals("off", s.plugins().getFirst().status());
        });
        assertEquals("runs 1", lastDisplay("tog").get("line").asText(), "no run while off");
        assertEquals("terminal", of("plugins.toggled").getFirst().get("by").asText());
    }

    @Test
    void noPluginsWithoutTheAccessFlagOrWhenDisabled() throws Exception {
        plugin("any", "{\"description\": \"x\", \"events\": [\"*\"]}", "function onEvents() {}");
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE),
                (bus, tc) -> ReplayProvider.ofReplies(List.of("done"), bus, tc))) {
            assertNull(s.pluginRunner(), "-p and tests: no plugins unless asked");
        }
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse("{\"plugins\": {\"enabled\": false}}", "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).plugins(true),
                (bus, tc) -> ReplayProvider.ofReplies(List.of("done"), bus, tc))) {
            assertNull(s.pluginRunner());
        }
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse("{\"plugins\": {\"disabled\": [\"any\"]}}", "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).plugins(true),
                (bus, tc) -> ReplayProvider.ofReplies(List.of("done"), bus, tc))) {
            assertTrue(s.plugins().isEmpty());
        }
    }

    @Test
    void theExampleWorks() throws Exception {
        Path example = Path.of("..", "examples", ".jharness", "plugins", "changes")
                .toAbsolutePath()
                .normalize();
        Path d = Files.createDirectories(tmp.resolve("home/.jharness/plugins/changes"));
        Files.copy(example.resolve("plugin.json"), d.resolve("plugin.json"));
        Files.copy(example.resolve("plugin.js"), d.resolve("plugin.js"));
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("a.txt"), "old");
        Path log;
        SimClock clock = new SimClock();
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE)
                        .plugins(true)
                        .clock(clock),
                (bus, tc) -> replay = ReplayProvider.ofReplies(
                        List.of("```js\napi.writeFile('a.txt', 'new'); 'ok'\n```", "done"), bus, tc))) {
            s.loop().turn("change a.txt", x -> {});
            settle(s, clock);
            Session.Plugin p = s.plugins().getFirst();
            assertTrue(
                    p.actions().stream()
                            .anyMatch(a -> a.get("id").asText().equals("review")
                                    && a.get("kind").asText().equals("send")),
                    p.actions().toString());
            assertTrue(p.actions().stream()
                    .anyMatch(a -> a.get("id").asText().equals("refresh")
                            && a.get("kind").asText().equals("run")));
            assertTrue(s.pluginAction("changes", "review", "terminal").startsWith("Review"));
            log = s.logPath();
        }
        events = SessionLog.read(log);
        assertEquals(
                "no git · 0 files changed",
                of("plugins.display").getFirst().get("line").asText(),
                "init ran first");
        assertEquals(1, of("plugin.changes.count").getLast().get("files").asInt(), "its own event");
        assertTrue(of("api.call").stream()
                .anyMatch(e -> e.get("agent").asText().equals("plugin-changes")
                        && e.get("api").asText().equals("git")));
        String line = lastDisplay("changes").get("line").asText();
        assertEquals("no git · 1 file changed", line, of("plugins.failed").toString());
    }
    /** Spec 170: the example plugin names the branch; api.git status answers in porcelain ("## main"), not "On branch main". */
    @Test
    void theExampleShowsTheBranch() throws Exception {
        Path example = Path.of("..", "examples", ".jharness", "plugins", "changes")
                .toAbsolutePath()
                .normalize();
        Path d = Files.createDirectories(tmp.resolve("home/.jharness/plugins/changes"));
        Files.copy(example.resolve("plugin.json"), d.resolve("plugin.json"));
        Files.copy(example.resolve("plugin.js"), d.resolve("plugin.js"));
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Process git = new ProcessBuilder("git", "-C", ws.toString(), "init", "-q", "-b", "feature/x")
                .redirectErrorStream(true)
                .start();
        git.getInputStream().readAllBytes();
        assertEquals(0, git.waitFor());
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).plugins(true),
                (bus, tc) -> replay = ReplayProvider.ofReplies(List.of("done"), bus, tc))) {
            assertTrue(s.pluginRunner().awaitIdle(Duration.ofSeconds(30)));
            log = s.logPath();
        }
        events = SessionLog.read(log);
        assertEquals(
                "feature/x · 0 files changed",
                of("plugins.display").getFirst().get("line").asText(),
                of("plugins.failed").toString());
    }
}
