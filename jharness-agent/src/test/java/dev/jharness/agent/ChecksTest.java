package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.CheckSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Decision;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 164 (D-200): checks after a step that changed files and before a turn ends. */
class ChecksTest {

    @TempDir
    Path tmp;

    ReplayProvider replay;
    List<JsonNode> events;

    /** A project tool on git: {@code version} passes, {@code bad} fails with a fatal line, {@code marker} passes once marker.cfg says so. */
    private Path workspace() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.createDirectories(ws.resolve(".jharness/tools"));
        Files.writeString(ws.resolve(".jharness/tools/gitv.json"), """
                {"description": "git checks", "executable": "git", "proxy": "none",
                 "operations": {"version": {"args": ["--version"]},
                                "bad": {"args": ["rev-parse", "--verify", "no-such-ref-164"]},
                                "marker": {"args": ["config", "--file", "marker.cfg", "--get", "check.ok"]}}}
                """);
        return ws;
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private Session open(String checks, PermissionGate gate, String... replies) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = workspace();
        Settings settings = Settings.parse("{\"checks\": " + checks + "}", "test");
        return Session.open(
                home,
                ws,
                settings,
                Session.Access.gate(gate).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private void run(String checks, String... replies) throws Exception {
        try (Session s = open(checks, PermissionGate.allowAll(), replies)) {
            s.loop().turn("go", d -> {});
            events = SessionLog.read(s.logPath());
        }
    }

    private String request(int i) {
        return replay.requests().get(i).messages().getLast().content();
    }

    private List<JsonNode> of(String type) {
        return events.stream().filter(e -> e.get("type").asText().equals(type)).toList();
    }

    @Test
    void afterEditRunsOncePerStepThatChangedMatchingFiles() throws Exception {
        run(
                """
                {"afterEdit": [{"tool": "gitv", "op": "version", "label": "src check", "paths": ["src/**"]},
                               {"tool": "gitv", "op": "bad", "label": "docs check", "paths": ["*.md"]}]}
                """,
                js("api.writeFile('src/a.txt', 'one'); api.writeFile('src/b.txt', 'two'); 'wrote'"),
                js("api.readFile('src/a.txt')"),
                js("api.writeFile('docs/README.md', 'hi'); 'doc'"),
                "done");
        String first = request(1);
        assertTrue(first.contains("Result: wrote\n\n" + Checks.AFTER_EDIT_HEAD + "- src check: passed ("), first);
        assertFalse(first.contains("docs check"), "its glob matched nothing: " + first);
        assertFalse(
                request(2).contains("JHarness ran these checks"),
                "a step that changed nothing runs none: " + request(2));
        String third = request(3);
        assertTrue(third.contains("- docs check: FAILED (exit "), third);
        assertTrue(third.contains("fatal:"), "the failing line reaches the model: " + third);
        assertFalse(third.contains("src check"), third);
        List<JsonNode> started = of("check.started");
        assertEquals(2, started.size(), "once per step, two files or not");
        assertEquals("afterEdit", started.getFirst().get("when").asText());
        assertEquals(1, started.getFirst().get("step").asInt());
        List<JsonNode> finished = of("check.finished");
        assertEquals("passed", finished.getFirst().get("outcome").asText());
        assertEquals(0, finished.getFirst().get("exitCode").asInt());
        assertTrue(finished.getFirst().has("durationMs"));
        assertEquals("failed", finished.get(1).get("outcome").asText());
        assertNotEquals(0, finished.get(1).get("exitCode").asInt());
        assertTrue(
                finished.get(1).get("summary").asText().startsWith("fatal:"),
                finished.get(1).toString());
        assertTrue(
                of("api.call").stream()
                        .anyMatch(e -> e.get("api").asText().equals("tool")
                                && e.get("summary").asText().startsWith("gitv bad")),
                "a check is an api.tool call like any other");
        assertTrue(
                of("permission.decided").stream()
                        .anyMatch(e -> e.get("api").asText().equals("tool")),
                "the gate decided it");
    }

    @Test
    void aFailingBeforeDoneMakesTheAgentGoOnAtMostMaxContinuesTimes() throws Exception {
        run(
                "{\"beforeDone\": [{\"tool\": \"gitv\", \"op\": \"marker\", \"label\": \"marker\"}], \"maxContinues\": 2}",
                js("api.writeFile('a.txt', 'x'); 'ok'"),
                "done 1",
                "done 2",
                "done 3",
                "never");
        assertEquals(4, replay.requests().size(), "two continues, then the turn ends");
        assertTrue(request(2).startsWith(Checks.BEFORE_DONE_HEAD + " (1 of 2):\n- marker: FAILED (exit 1"), request(2));
        assertTrue(request(3).contains("(2 of 2)"), request(3));
        assertEquals(3, of("check.finished").size());
        JsonNode still = of("checks.still_failing").getFirst();
        assertEquals("[\"marker\"]", still.get("checks").toString());
        assertEquals(2, still.get("tries").asInt());
        assertEquals("done", of("turn.completed").getFirst().get("stopReason").asText());
    }

    @Test
    void aPassingBeforeDoneEndsTheTurnAndATurnWithoutChangesRunsNone() throws Exception {
        try (Session s = open(
                "{\"beforeDone\": [{\"tool\": \"gitv\", \"op\": \"marker\"}]}",
                PermissionGate.allowAll(),
                js("api.writeFile('marker.cfg', '[check]\\n  ok = yes\\n'); 'ok'"),
                "done",
                "just an answer")) {
            s.loop().turn("fix it", d -> {});
            s.loop().turn("a question", d -> {});
            events = SessionLog.read(s.logPath());
        }
        assertEquals(3, replay.requests().size(), "no continue");
        List<JsonNode> finished = of("check.finished");
        assertEquals(1, finished.size(), "the second turn changed nothing: " + finished);
        assertEquals("passed", finished.getFirst().get("outcome").asText());
        assertEquals("beforeDone", finished.getFirst().get("when").asText());
        assertTrue(of("checks.still_failing").isEmpty());
    }

    /** Spec 221: checks and stop hooks are for finished work; a turn whose last code never ran isn't. */
    @Test
    void aTurnThatEndsWithNoActionRunsNoChecksOrStopHook() throws Exception {
        Path hooks = Files.createDirectories(tmp.resolve("home/.jharness/hooks"));
        Files.writeString(hooks.resolve("more.js"), "function stop(turn) { return {continue: 'go on'}; }");
        String miss = "```\napi.readFile('a.txt')\n```";
        run(
                "{\"beforeDone\": [{\"tool\": \"gitv\", \"op\": \"marker\"}]}",
                js("api.writeFile('a.txt', 'x'); 'ok'"),
                miss,
                miss,
                miss,
                "never");
        assertEquals(4, replay.requests().size());
        assertEquals(
                "no_action", of("turn.completed").getFirst().get("stopReason").asText());
        assertTrue(of("check.started").isEmpty());
        assertTrue(of("hook.ran").isEmpty(), "" + of("hook.ran"));
    }

    @Test
    void aCheckThatCantRunIsAnErrorAndNeverMakesTheAgentGoOn() throws Exception {
        run(
                "{\"afterEdit\": [{\"tool\": \"nosuch\", \"op\": \"x\"}], \"beforeDone\": [{\"tool\": \"nosuch\", \"op\": \"x\"}]}",
                js("api.writeFile('a.txt', 'x'); 'ok'"),
                "done",
                "never");
        assertEquals(2, replay.requests().size());
        assertTrue(request(1).contains("- nosuch x: could not run: "), request(1));
        assertTrue(of("check.finished").stream()
                .allMatch(e -> e.get("outcome").asText().equals("error")));
        assertTrue(of("checks.still_failing").isEmpty());
    }

    @Test
    void theGateDecidesEveryCheckAndHooksSeeIt() throws Exception {
        Path hooks = Files.createDirectories(tmp.resolve("home/.jharness/hooks"));
        Files.writeString(
                hooks.resolve("note.js"),
                "function postTool(call) { return call.api === 'tool' ? {message: 'saw ' + call.summary} : null; }");
        PermissionGate noBuilds =
                op -> op.kind() == Operation.Kind.BUILD ? Decision.deny("no builds here") : Decision.allow("test");
        try (Session s = open(
                "{\"afterEdit\": [{\"tool\": \"gitv\", \"op\": \"version\"}]}",
                noBuilds,
                js("api.writeFile('a.txt', 'x'); 'ok'"),
                "done")) {
            s.loop().turn("go", d -> {});
            events = SessionLog.read(s.logPath());
        }
        String r = request(1);
        assertTrue(r.contains("- gitv version: could not run: permission denied: no builds here"), r);
        assertTrue(r.contains("Hook notes:\n[note] saw gitv version"), "the hook saw the check's call: " + r);
        assertEquals("error", of("check.finished").getFirst().get("outcome").asText());
    }

    @Test
    void checksOffForTheSessionRunNothing() throws Exception {
        try (Session s = open(
                "{\"afterEdit\": [{\"tool\": \"gitv\", \"op\": \"version\"}], \"beforeDone\": [{\"tool\": \"gitv\", \"op\": \"bad\"}]}",
                PermissionGate.allowAll(),
                js("api.writeFile('a.txt', 'x'); 'ok'"),
                "done")) {
            assertTrue(s.checksOn(false));
            assertTrue(
                    s.describeChecks().getFirst().startsWith("Checks are off for this session"),
                    s.describeChecks().toString());
            s.loop().turn("go", d -> {});
            events = SessionLog.read(s.logPath());
        }
        assertTrue(of("check.started").isEmpty());
        assertEquals(2, replay.requests().size());
        assertFalse(of("checks.toggled").getFirst().get("on").asBoolean());
    }

    @Test
    void describeListsTheChecksAndTheirLastResults() throws Exception {
        try (Session s = open(
                "{\"afterEdit\": [{\"tool\": \"gitv\", \"op\": \"version\", \"paths\": [\"*.txt\"]}],"
                        + " \"beforeDone\": [{\"tool\": \"gitv\", \"op\": \"bad\"}], \"maxContinues\": 0}",
                PermissionGate.allowAll(),
                js("api.writeFile('a.txt', 'x'); 'ok'"),
                "done")) {
            assertTrue(
                    s.describeChecks().contains("  gitv version (*.txt) · not run yet"),
                    s.describeChecks().toString());
            s.loop().turn("go", d -> {});
            List<String> d = s.describeChecks();
            assertTrue(d.getFirst().startsWith("Checks are on"), d.toString());
            assertTrue(d.stream().anyMatch(l -> l.startsWith("  gitv version (*.txt) · passed in ")), d.toString());
            assertTrue(
                    d.stream().anyMatch(l -> l.startsWith("  gitv bad · failed in ") && l.contains(": fatal:")),
                    d.toString());
            events = SessionLog.read(s.logPath());
        }
        assertEquals(1, of("checks.still_failing").size(), "maxContinues 0: the user is told at once");
        assertEquals(2, replay.requests().size());
    }

    @Test
    void aSubagentsChangesCountForMainUnlessSubagentsRunChecks() {
        EventBus bus = new EventBus("s");
        Checks main =
                new Checks(new CheckSettings(List.of(), List.of(), false, 2, 4000), bus, () -> new Origin("main", 0));
        bus.publish(
                new Origin("sub-1", 1),
                "file.changed",
                Json.object().put("path", "a.txt").put("diff", ""));
        bus.publish(
                new Origin("hook-x", 1),
                "file.changed",
                Json.object().put("path", "b.txt").put("diff", ""));
        assertEquals(List.of("a.txt"), main.stepChanged("main"), "a hook's change isn't the agents'");
        assertTrue(main.dirty("main"));
        assertFalse(main.runsFor("sub-1"));
        EventBus bus2 = new EventBus("s2");
        Checks each =
                new Checks(new CheckSettings(List.of(), List.of(), true, 2, 4000), bus2, () -> new Origin("main", 0));
        bus2.publish(
                new Origin("sub-1", 1),
                "folder.deleted",
                Json.object().put("path", "old").put("files", 1).put("bytes", 1));
        assertTrue(each.runsFor("sub-1"));
        assertTrue(each.dirty("sub-1"));
        assertFalse(each.dirty("main"));
        each.beginStep("sub-1");
        assertEquals(List.of(), each.stepChanged("sub-1"), "a step starts with no changes");
    }

    @Test
    void shortOutputIsWholeAndLongOutputGivesFailingLinesFirst() {
        assertEquals("all good", Checks.trim("  all good\n", 500));
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 400; i++) {
            sb.append("compiling module ").append(i).append('\n');
            if (i == 7) {
                sb.append("src/app.ts:3:7 error 'x' is never used\n");
            }
            if (i == 200) {
                sb.append("[ERROR] Failed to execute goal\n");
            }
        }
        sb.append("BUILD FAILURE");
        String t = Checks.trim(sb.toString(), 600);
        assertTrue(
                t.startsWith(
                        "Failing lines:\nsrc/app.ts:3:7 error 'x' is never used\n[ERROR] Failed to execute goal\nBUILD FAILURE\nLast lines:\n"),
                t);
        assertTrue(t.contains("compiling module 399\nBUILD FAILURE\n["), t);
        assertTrue(t.endsWith(" characters left out]"), t);
        assertTrue(t.length() <= 600 + 80, "about the cap: " + t.length());
        String noFail = Checks.trim("x".repeat(5000), 500);
        assertTrue(noFail.startsWith("Last lines:\n" + "x".repeat(400)), noFail);
        assertEquals("src/app.ts:3:7 error 'x' is never used", Checks.summary(sb.toString()));
        assertEquals("last", Checks.summary("first\nlast\n\n"));
    }

    @Test
    void globsMatchNamesAnywhereAndPathsFromTheRoot() {
        assertTrue(Checks.matches(List.of(), List.of("x")));
        assertTrue(Checks.matches(List.of("*.java"), List.of("src/main/A.java")));
        assertTrue(Checks.matches(List.of("*.java"), List.of("A.java")));
        assertFalse(Checks.matches(List.of("*.java"), List.of("A.kt")));
        assertTrue(Checks.matches(List.of("web/**"), List.of("web/src/app.ts")));
        assertFalse(Checks.matches(List.of("web/**"), List.of("api/main.go", "webapp/x")));
        assertTrue(Checks.matches(List.of("**/pom.xml"), List.of("pom.xml")));
        assertTrue(Checks.matches(List.of("**/pom.xml"), List.of("core/pom.xml")));
    }

    @Test
    void theCodeIsOneToolCallWithJsonLiterals() throws Exception {
        CheckSettings c = Settings.parse(
                        "{\"checks\": {\"afterEdit\": [{\"tool\": \"npm\", \"op\": \"run\", \"script\": \"a'); x('\"}]}}",
                        "s")
                .checks();
        String code = Checks.code(c.afterEdit().getFirst());
        assertTrue(code.contains("api.tool(\"npm\", {\"op\":\"run\",\"script\":\"a'); x('\"})"), code);
    }

    /** The step feedback parts run in order, each its own block: checks before language-server diagnostics (spec 166 seam). */
    @Test
    void stepFeedbackPartsRunInOrder() {
        List<String> seen = new java.util.ArrayList<>();
        AgentLoop.StepFeedback checks = part("checks", seen);
        AgentLoop.StepFeedback lsp = part("lsp", seen);
        assertNull(AgentLoop.StepFeedback.all(null, null));
        assertSame(lsp, AgentLoop.StepFeedback.all(null, lsp));
        AgentLoop.StepFeedback both = AgentLoop.StepFeedback.all(checks, lsp);
        both.beginStep("main");
        assertEquals("\n\n[checks 3]\n\n[lsp 3]", both.afterStep(null, 3, () -> false));
        assertEquals(List.of("checks begin main", "lsp begin main"), seen);
    }

    private static AgentLoop.StepFeedback part(String name, List<String> seen) {
        return new AgentLoop.StepFeedback() {
            @Override
            public void beginStep(String agent) {
                seen.add(name + " begin " + agent);
            }

            @Override
            public String afterStep(Origin who, int step, java.util.function.BooleanSupplier stop) {
                return "\n\n[" + name + " " + step + "]";
            }
        };
    }
}
