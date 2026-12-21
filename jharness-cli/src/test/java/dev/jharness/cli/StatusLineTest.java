package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.config.UiSettings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 042: the status line's values, its built-in line, the script, and the refresh throttle. */
class StatusLineTest {

    @TempDir
    Path tmp;

    private static Event event(
            String agent, int turn, String type, com.fasterxml.jackson.databind.node.ObjectNode body) {
        EventBus bus = new EventBus("s-test");
        return bus.publish(new Origin(agent, turn), type, body);
    }

    @Test
    void valuesComeFromEvents() {
        StatusState s = new StatusState();
        s.profile = "claude";
        s.model = "claude-opus-5-5";
        s.contextWindow = 200_000;
        s.workspace = "shop";
        s.clock = () -> 100_000;
        assertEquals("claude (claude-opus-5-5) · ~0% of 200K · main · ask · shop", s.line(UiSettings.STATUS_ITEMS));
        s.agent = "sub-2";
        assertTrue(
                s.line(UiSettings.STATUS_ITEMS).contains(" · sub-2 · ask"), "spec 067: the agent the prompt talks to");
        s.agent = "main";
        assertTrue(s.apply(event("main", 3, "turn.started", Json.object().put("prompt", "go"))));
        assertTrue(s.apply(event(
                "main",
                3,
                "model.completed",
                Json.object()
                        .put("provider", "anthropic")
                        .put("model", "m")
                        .put("stopReason", "end_turn")
                        .put("inputTokens", 80_000)
                        .put("outputTokens", 2_000)
                        .put("cacheReadTokens", 76_500))));
        assertTrue(s.apply(event(
                "sub-1",
                1,
                "subagent.started",
                Json.object()
                        .put("task", "t")
                        .put("customAgent", "default")
                        .put("model", "m")
                        .put("maxSteps", 5)
                        .put("background", true))));
        assertTrue(s.apply(event(
                "sub-2",
                1,
                "subagent.started",
                Json.object()
                        .put("task", "t")
                        .put("customAgent", "default")
                        .put("model", "m")
                        .put("maxSteps", 5)
                        .put("background", true))));
        assertTrue(s.apply(event(
                "sub-2",
                1,
                "subagent.waiting",
                Json.object().put("summary", "q").put("api", "ask"))));
        assertFalse(
                s.apply(event(
                        "sub-3",
                        1,
                        "subagent.started",
                        Json.object()
                                .put("task", "t")
                                .put("customAgent", "default")
                                .put("model", "m")
                                .put("maxSteps", 5)
                                .put("background", false))),
                "a foreground subagent isn't listed");
        assertFalse(
                s.apply(event("main", 3, "model.delta", Json.object().put("text", "x"))),
                "streamed chunks never refresh");
        assertFalse(
                s.apply(event(
                        "sub-1",
                        1,
                        "model.completed",
                        Json.object()
                                .put("provider", "p")
                                .put("model", "m")
                                .put("stopReason", "s")
                                .put("inputTokens", 5))),
                "a subagent's count isn't the main context");
        assertEquals(
                "claude (claude-opus-5-5) · 41% of 200K · main · ask · 1 running, 1 held · cache 77K read · turn 3 · working 0s · shop",
                s.line(UiSettings.STATUS_ITEMS));
        assertEquals("turn 3 · working 0s · 41% of 200K", s.line(List.of("turn", "context")));
        s.plan = true;
        assertEquals("plan", s.line(List.of("mode")), "spec 071: the name, as for the other modes");
        assertTrue(s.apply(event(
                "sub-1",
                1,
                "subagent.completed",
                Json.object().put("stopReason", "done").put("steps", 1).put("durationMs", 5))));
        JsonNode snap = s.snapshot(UiSettings.STATUS_ITEMS);
        assertEquals(41, snap.get("context").get("percent").asInt());
        assertEquals(0, snap.get("agents").get("running").asInt());
        assertEquals(1, snap.get("agents").get("held").asInt());
        assertEquals(76_500, snap.get("cache").get("readTokens").asInt());
        assertEquals(3, snap.get("turn").asInt());
        assertTrue(snap.get("busy").asBoolean());
        assertTrue(snap.get("line").asText().contains("1 held"));
        // Spec 055: a held main-agent question counts as held; the turn's end clears "working".
        assertTrue(s.apply(event(
                "main",
                3,
                "question.waiting",
                Json.object().put("api", "writeFile").put("summary", "write a.txt"))));
        assertEquals(
                2, s.snapshot(UiSettings.STATUS_ITEMS).get("agents").get("held").asInt());
        assertTrue(s.apply(event(
                "main",
                3,
                "question.wait_ended",
                Json.object().put("api", "writeFile").put("outcome", "asked"))));
        assertTrue(s.apply(event(
                "main",
                3,
                "turn.completed",
                Json.object().put("stopReason", "done").put("steps", 1))));
        assertEquals("turn 3", s.line(List.of("turn")));
        assertEquals("1.5K", StatusState.kilo(1_500));
        assertEquals("33K", StatusState.kilo(32_768));
        assertEquals("1M", StatusState.kilo(1_000_000));
    }

    /** Spec 085: /model changes the context item at once, to the new model's window. */
    @Test
    void aModelSwitchShowsTheNewWindow() {
        StatusState s = new StatusState();
        s.profile = "qwen";
        s.model = "qwen3.5-9b";
        s.contextWindow = 144_000;
        s.contextTokens = 16_000;
        s.workspace = "shop";
        s.clock = () -> 100_000;
        assertEquals("qwen (qwen3.5-9b) · ~11% of 144K · main · ask · shop", s.line(UiSettings.STATUS_ITEMS));
        assertTrue(s.apply(event(
                "main",
                3,
                "session.model_changed",
                Json.object()
                        .put("profile", "sonnet")
                        .put("provider", "anthropic")
                        .put("model", "claude-sonnet-5-5")
                        .put("contextWindow", 200_000))));
        assertEquals("sonnet (claude-sonnet-5-5) · ~8% of 200K · main · ask · shop", s.line(UiSettings.STATUS_ITEMS));
        assertTrue(s.apply(event(
                "main",
                4,
                "session.model_changed",
                Json.object().put("profile", "old").put("provider", "p").put("model", "m"))));
        assertTrue(s.line(UiSettings.STATUS_ITEMS).contains("of 200K"), "an event without a window keeps the last one");
    }

    @Test
    void aContinuedSubagentRunsAgain() {
        StatusState s = new StatusState();
        assertTrue(s.apply(event(
                "sub-1",
                1,
                "subagent.started",
                Json.object()
                        .put("task", "t")
                        .put("customAgent", "default")
                        .put("model", "m")
                        .put("maxSteps", 5)
                        .put("background", true))));
        assertTrue(s.apply(event(
                "sub-1",
                1,
                "subagent.completed",
                Json.object().put("stopReason", "done").put("steps", 1).put("durationMs", 5))));
        assertEquals("", s.line(List.of("agents")));
        assertTrue(s.apply(event(
                "sub-1",
                2,
                "subagent.continued",
                Json.object().put("message", "again").put("background", true))));
        assertEquals("1 running", s.line(List.of("agents")));
        assertFalse(s.apply(event(
                "sub-2",
                2,
                "subagent.continued",
                Json.object().put("message", "x").put("background", false))));
    }

    /** Spec 078, AC-03: from a request to its first chunk the line says the model is being waited for, then working, with seconds. */
    @Test
    void waitingAndWorkingCountSeconds() {
        StatusState s = new StatusState();
        long[] now = {50_000};
        s.clock = () -> now[0];
        List<String> turn = List.of("turn");
        assertEquals("", s.line(turn), "nothing before the first turn");
        assertFalse(
                s.apply(event(
                        "main",
                        7,
                        "model.request",
                        Json.object().put("provider", "anthropic").put("model", "m"))),
                "no turn runs");
        assertTrue(s.apply(event("main", 7, "turn.started", Json.object().put("prompt", "go"))));
        assertEquals("turn 7 · working 0s", s.line(turn));
        now[0] += 2_000;
        assertTrue(s.apply(event(
                "main",
                7,
                "model.request",
                Json.object().put("provider", "anthropic").put("model", "m"))));
        now[0] += 4_500;
        assertEquals("turn 7 · waiting for the model 4s", s.line(turn));
        JsonNode snap = s.snapshot(turn);
        assertTrue(snap.get("waiting").asBoolean());
        assertEquals(6, snap.get("busySeconds").asInt());
        assertFalse(
                s.apply(event("sub-1", 1, "model.delta", Json.object().put("text", "x"))),
                "a subagent's chunk doesn't end the main wait");
        assertTrue(
                s.apply(event("main", 7, "model.thinking_delta", Json.object().put("text", "hm"))),
                "the first chunk ends the wait");
        assertFalse(
                s.apply(event("main", 7, "model.delta", Json.object().put("text", "x"))), "later chunks never refresh");
        assertEquals("turn 7 · working 6s", s.line(turn));
        assertTrue(s.apply(event(
                "main",
                7,
                "model.request",
                Json.object().put("provider", "anthropic").put("model", "m"))));
        now[0] += 60_000;
        assertTrue(s.apply(event(
                "main",
                7,
                "model.completed",
                Json.object().put("provider", "p").put("model", "m").put("stopReason", "end_turn"))));
        assertEquals("turn 7 · working 1m 06s", s.line(turn), "a reply with no chunks ends the wait too");
        assertTrue(s.apply(event(
                "main",
                7,
                "turn.completed",
                Json.object().put("stopReason", "done").put("steps", 1))));
        assertEquals("turn 7", s.line(turn));
        assertFalse(s.snapshot(turn).get("waiting").asBoolean());
        assertEquals(0, s.snapshot(turn).get("busySeconds").asInt());
        assertEquals("59s", StatusState.elapsed(59));
        assertEquals("1h 01m", StatusState.elapsed(3_700));
    }

    /** Spec 078, AC-03: renders and paints happen one at a time, so the last line painted shows the latest values. */
    @Test
    void theLastPaintShowsTheLatestValues() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home-p"));
        Path ws = Files.createDirectories(tmp.resolve("shop-p"));
        List<String> painted = new CopyOnWriteArrayList<>();
        try (Session session = Session.open(
                        home,
                        ws,
                        Settings.defaults(),
                        Session.Access.prompter(op -> Prompter.Answer.ONCE),
                        (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns));
                StatusLine line = new StatusLine(
                        session,
                        List.of("turn"),
                        null,
                        text -> {
                            // A slow terminal widens the window in which an older render could paint last.
                            try {
                                Thread.sleep(2); // real time: a slow terminal, the window this test widens
                            } catch (InterruptedException e) {
                                Thread.currentThread().interrupt();
                            }
                            painted.add(text);
                        },
                        n -> {})) {
            for (int i = 1; i <= 20; i++) {
                int turn = i;
                Thread a = Thread.ofPlatform().start(line::refreshNow);
                Thread b = Thread.ofPlatform().start(() -> {
                    line.onEvent(
                            event("main", turn, "turn.started", Json.object().put("prompt", "p")));
                    line.refreshNow();
                });
                a.join();
                b.join();
                assertTrue(
                        painted.getLast().startsWith("turn " + turn + " · working"), "round " + turn + ": " + painted);
            }
        }
    }

    private StatusScript script(String js) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home-" + Integer.toHexString(js.hashCode())));
        Path f = Files.createDirectories(home.resolve(".jharness")).resolve("statusline.js");
        Files.writeString(f, js);
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-------"));
        return StatusScript.load(home, Settings.defaults().sandbox());
    }

    @Test
    void theScriptGetsTheSnapshotAndNoApi() throws Exception {
        try (StatusScript s = script(
                "function status(s) { return s.model + ' ' + s.context.percent + '% ' + typeof api + '\\u001b[31m'; }")) {
            StatusScript.Outcome o = s.run(
                    Json.object().put("model", "q").set("context", Json.object().put("percent", 12)));
            assertTrue(o.ok(), String.valueOf(o));
            assertTrue(o.line().startsWith("q 12% undefined"), o.line());
            assertFalse(o.line().contains("\u001b"), "escaped for the terminal");
        }
    }

    @Test
    void scriptFailuresAreReported() throws Exception {
        try (StatusScript s = script("function status(s) { throw new Error('boom'); }")) {
            StatusScript.Outcome o = s.run(Json.object());
            assertEquals("error", o.reason());
            assertTrue(o.error().contains("boom"), o.error());
        }
        try (StatusScript s = script("function status(s) { return 42; }")) {
            assertEquals("type", s.run(Json.object()).reason());
        }
        try (StatusScript s = script("const x = 1;")) {
            assertTrue(s.run(Json.object()).error().contains("no status(s) function"));
        }
        try (StatusScript s = script("function status(s) { return api.readFile('a'); }")) {
            assertEquals("error", s.run(Json.object()).reason(), "no api");
        }
        try (StatusScript s = script(
                "function status(s) { const a = []; while (true) { a.push('xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' + a.length); } }")) {
            StatusScript.Outcome o = s.run(Json.object());
            assertFalse(o.ok());
            assertTrue(List.of("limit", "timeout", "error").contains(o.reason()), o.toString());
        }
        Path home = Files.createDirectories(tmp.resolve("home-open/.jharness"));
        Path f = Files.writeString(home.resolve("statusline.js"), "function status() { return 'x'; }");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-rw-rw-"));
        var e = assertThrows(
                java.io.IOException.class,
                () -> StatusScript.load(
                        tmp.resolve("home-open"), Settings.defaults().sandbox()));
        assertTrue(e.getMessage().contains("others can write it"), e.getMessage());
        assertNull(StatusScript.load(tmp.resolve("nobody"), Settings.defaults().sandbox()), "no file, no script");
    }

    /** Spec 179 (D-215): the status line script gets the shared check: another owner, or ~/.jharness open to others, is refused. */
    @Test
    void aScriptAnotherUserOwnsOrInAnOpenFolderIsRefused() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home-foreign/.jharness"));
        Path f = Files.writeString(home.resolve("statusline.js"), "function status() { return 'x'; }");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-rw-r--"));
        try (StatusScript s = StatusScript.load(
                tmp.resolve("home-foreign"), Settings.defaults().sandbox())) {
            assertNotNull(s, "group write is allowed");
        }
        String me = Files.getOwner(f).getName();
        String was = System.getProperty("user.name");
        System.setProperty("user.name", "someone-else");
        try {
            var e = assertThrows(
                    java.io.IOException.class,
                    () -> StatusScript.load(
                            tmp.resolve("home-foreign"), Settings.defaults().sandbox()));
            assertTrue(
                    e.getMessage().contains("belongs to " + me + ", not you")
                            && e.getMessage().contains("chown"),
                    e.getMessage());
        } finally {
            System.setProperty("user.name", was);
        }
        Files.setPosixFilePermissions(home, PosixFilePermissions.fromString("rwxrwxrwx"));
        var e = assertThrows(
                java.io.IOException.class,
                () -> StatusScript.load(
                        tmp.resolve("home-foreign"), Settings.defaults().sandbox()));
        assertEquals("others can write it or its folder; run chmod o-w on them", e.getMessage());
    }

    @Test
    void aSlowScriptIsTurnedOff() throws Exception {
        try (StatusScript s = script(
                "function status(s) { if (!s.slow) return 'warm'; const t = Date.now(); while (Date.now() - t < 5000) {} return 'late'; }")) {
            assertEquals("warm", s.run(Json.object()).line());
            StatusScript.Outcome o = s.run(Json.object().put("slow", true));
            assertEquals("timeout", o.reason(), o.toString());
            assertTrue(s.off());
        }
    }

    @Test
    void refreshesAreThrottledAndFailuresFallBack() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home-t"));
        Path ws = Files.createDirectories(tmp.resolve("shop"));
        List<String> painted = new CopyOnWriteArrayList<>();
        List<String> notices = new CopyOnWriteArrayList<>();
        Path log;
        try (Session session = Session.open(
                        home,
                        ws,
                        Settings.defaults(),
                        Session.Access.prompter(op -> Prompter.Answer.ONCE),
                        (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns));
                StatusScript bad = script("function status(s) { throw new Error('bad line'); }");
                StatusLine line = new StatusLine(session, UiSettings.STATUS_ITEMS, bad, painted::add, notices::add)) {
            session.bus().subscribe(line::onEvent);
            for (int i = 1; i <= 50; i++) {
                session.bus()
                        .publish(Origin.main(i), "turn.started", Json.object().put("prompt", "p" + i));
            }
            Await.until(
                    "turn 50 painted",
                    () -> !painted.isEmpty() && painted.getLast().contains("turn 50"));
            assertTrue(painted.size() <= 5, "50 events, few refreshes: " + painted);
            assertTrue(
                    painted.getLast().contains("turn 50") && painted.getLast().contains("shop"),
                    "the default line in its place: " + painted);
            assertEquals(1, notices.size(), "one notice per distinct failure: " + notices);
            assertTrue(notices.getFirst().contains("bad line"), notices.toString());
            log = session.logPath();
        }
        List<JsonNode> events = SessionLog.read(log);
        assertEquals(
                1,
                events.stream()
                        .filter(e -> e.get("type").asText().equals("statusline.failed"))
                        .count());
        assertTrue(events.stream()
                .anyMatch(e -> e.get("type").asText().equals("statusline.ready")
                        && e.get("from").asText().equals("script")));
        assertTrue(
                events.stream()
                        .noneMatch(e -> e.get("type").asText().equals("sandbox.run_started")
                                && e.path("agent").asText().equals("statusline")),
                "the script's isolate events stay off the log");
    }

    /** Spec 065: examples/statusline.js, which docs/extensions.md shows, runs on a real snapshot. */
    @Test
    void theExampleScriptRuns() throws Exception {
        try (StatusScript s = script(Files.readString(Path.of("..", "examples", "statusline.js")))) {
            JsonNode snap = Json.object()
                    .put("model", "claude-opus-5-5")
                    .put("plan", true)
                    .put("busy", false)
                    .put("turn", 3)
                    .put("costUsd", 0.4213)
                    .put("branch", "main")
                    .put("detached", false)
                    .<com.fasterxml.jackson.databind.node.ObjectNode>set(
                            "context", Json.object().put("percent", 41).put("estimated", false))
                    .set("agents", Json.object().put("running", 1).put("held", 1));
            StatusScript.Outcome o = s.run(snap);
            assertTrue(o.ok(), String.valueOf(o));
            assertEquals(
                    "claude-opus-5-5 | 41% | PLAN | 1 running, 1 waiting for you | $0.42 | turn 3 | on main", o.line());
            StatusScript.Outcome none =
                    s.run(((com.fasterxml.jackson.databind.node.ObjectNode) snap).putNull("branch"));
            assertEquals(
                    "claude-opus-5-5 | 41% | PLAN | 1 running, 1 waiting for you | $0.42 | turn 3",
                    none.line(), "outside git");
        }
    }

    /** Spec 068 AC-02: the row of waiting questions: how many, who and what, oldest first, cut to the width. */
    @Test
    void theWaitingRow() {
        StatusState s = new StatusState();
        assertNull(s.waitingRow(80));
        s.agent = "sub-9";
        s.apply(event(
                "sub-2",
                1,
                "subagent.started",
                Json.object()
                        .put("task", "t")
                        .put("background", true)
                        .put("customAgent", "default")
                        .put("maxSteps", 10)));
        s.apply(event(
                "sub-2",
                1,
                "subagent.waiting",
                Json.object().put("api", "writeFile").put("summary", "write a.txt (5 bytes)")));
        s.apply(event(
                "main", 1, "question.waiting", Json.object().put("api", "git").put("summary", "git commit")));
        assertEquals("? 2 waiting: sub-2 (write a.txt (5 bytes)) · main (git commit)  /answer NAME", s.waitingRow(120));
        s.agent = "sub-2";
        assertEquals(
                "? 1 waiting: main (git commit)  /answer main", s.waitingRow(120), "not the agent the prompt talks to");
        s.agent = "main";
        assertEquals(
                "? 1 waiting: sub-2 (write a.txt (5 bytes))  /answer sub-2",
                s.waitingRow(120),
                "main's own are asked at once");
        s.agent = "sub-9";
        String cut = s.waitingRow(40);
        assertTrue(cut.length() <= 39, cut);
        assertTrue(cut.startsWith("? 2 waiting: "), cut);
        s.apply(event("sub-2", 1, "subagent.wait_ended", Json.object().put("outcome", "asked")));
        assertEquals("? 1 waiting: main (git commit)  /answer main", s.waitingRow(120));
        s.apply(event(
                "main",
                1,
                "question.wait_ended",
                Json.object().put("api", "git").put("outcome", "asked")));
        assertNull(s.waitingRow(120), "none waits");
        s.apply(event(
                "sub-3", 1, "subagent.waiting", Json.object().put("api", "git").put("summary", "push")));
        s.apply(event(
                "sub-3",
                1,
                "subagent.completed",
                Json.object().put("stopReason", "stopped").put("steps", 1).put("durationMs", 5)));
        assertNull(s.waitingRow(120), "a finished subagent asks nothing");
        for (int i = 1; i <= 6; i++) {
            s.apply(event(
                    "sub-" + i,
                    1,
                    "subagent.waiting",
                    Json.object().put("api", "writeFile").put("summary", "write file" + i + ".txt")));
        }
        String r = s.waitingRow(80);
        assertTrue(r.startsWith("? 6 waiting: sub-1 (write file1.txt) · "), r);
        assertTrue(r.matches(".* · \\+\\d more  /answer NAME"), r);
        assertTrue(r.length() <= 79, r);
    }

    /** Spec 137: the workspace item names the branch, or the short commit of a detached HEAD; git.branch changes it. */
    @Test
    void theWorkspaceShowsTheBranch() {
        StatusState s = new StatusState();
        s.workspace = "menu.stream";
        assertEquals("menu.stream", s.line(List.of("workspace")), "outside git, as before");
        s.branch = "master";
        assertEquals("menu.stream (master)", s.line(List.of("workspace")));
        assertEquals("ask", s.line(List.of("mode")), "a line without the workspace item has no branch");
        assertTrue(s.apply(event(
                "main",
                0,
                "git.branch",
                Json.object().put("branch", "3714d5d").put("detached", true).put("before", "master"))));
        assertEquals("menu.stream (3714d5d)", s.line(List.of("workspace")));
        JsonNode snap = s.snapshot(List.of("workspace"));
        assertEquals("3714d5d", snap.get("branch").asText());
        assertTrue(snap.get("detached").asBoolean());
        assertTrue(s.apply(event(
                "main",
                0,
                "git.branch",
                Json.object().putNull("branch").put("detached", false).put("before", "3714d5d"))));
        assertEquals("menu.stream", s.line(List.of("workspace")), "the repository went away");
        snap = s.snapshot(List.of("workspace"));
        assertTrue(snap.get("branch").isNull());
        assertFalse(snap.get("detached").asBoolean());
        s.branch = "feature/" + "a".repeat(60);
        String line = s.line(List.of("workspace"));
        assertEquals(
                "menu.stream (feature/" + "a".repeat(StatusState.BRANCH_MAX - 9) + "…)", line, "a long name is cut");
        assertEquals(
                "x".repeat(StatusState.BRANCH_MAX - 2) + "…",
                StatusState.cut("x".repeat(StatusState.BRANCH_MAX - 2) + "\uD83D\uDE00tail"),
                "never half of a surrogate pair");
    }

    /** Spec 137 AC-03: a branch name is a cloned repository's text; no escape sequence of it reaches the terminal. */
    @Test
    void aHostileBranchNameIsEscaped() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home-evil"));
        Path ws = Files.createDirectories(tmp.resolve("evil/.git")).getParent();
        String evil = "x\u001b]0;pwned\u0007\u001b[2J\u009b31m\u202eabc";
        Files.writeString(ws.resolve(".git/HEAD"), "ref: refs/heads/" + evil + "\n");
        List<String> painted = new CopyOnWriteArrayList<>();
        try (Session session = Session.open(
                        home,
                        ws,
                        Settings.defaults(),
                        Session.Access.prompter(op -> Prompter.Answer.ONCE),
                        (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns));
                StatusLine line = new StatusLine(session, List.of("workspace"), null, painted::add, n -> {})) {
            String r = line.render();
            assertEquals("evil (x\\e]0;pwned\\x07\\e[2J\\x9b31m\\u202eabc)", r);
            assertTrue(r.chars().noneMatch(c -> TerminalSafe.control((char) c) || TerminalSafe.bidi((char) c)), r);
            // The script gets the name as written; its result is escaped the same way.
            try (StatusScript script = script("function status(s) { return s.workspace + ' on ' + s.branch; }");
                    StatusLine scripted =
                            new StatusLine(session, List.of("workspace"), script, painted::add, n -> {})) {
                String sr = scripted.render();
                assertEquals("evil on x\\e]0;pwned\\x07\\e[2J\\x9b31m\\u202eabc", sr);
            }
        }
    }
}
