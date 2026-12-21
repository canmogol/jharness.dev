package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 148: closing idle subagents, by the agent with api.stopAgent and by the user with /close and the browser. */
class CloseAgentsTest {

    @TempDir
    Path tmp;

    ReplayProvider main;
    final Map<String, ReplayProvider> subs = new ConcurrentHashMap<>();

    private Session open(List<String> mainReplies, Map<String, List<String>> subReplies) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Session s = Session.open(
                home,
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(true),
                (bus, turns) -> main = ReplayProvider.ofReplies(mainReplies, bus, turns));
        s.runner().testProviders = t -> subs.computeIfAbsent(
                t.agent(), n -> ReplayProvider.ofReplies(subReplies.getOrDefault(n, List.of("no reply")), s.bus(), t));
        return s;
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private String resultOf(int request) {
        return main.requests().get(request).messages().getLast().content();
    }

    private static List<JsonNode> of(Path log, String type) throws Exception {
        return SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals(type))
                .toList();
    }

    /** AC-01, AC-02, AC-03, AC-05: stopAgent closes an idle subagent; it stays listed, messageAgent refuses it, a second close is a no-op. */
    @Test
    void stopAgentClosesAnIdleOne() throws Exception {
        Path log;
        try (Session s = open(
                List.of(
                        js("JSON.parse(api.spawnAgent({task: 'read'})).reply"),
                        js(
                                "const a = JSON.parse(api.agents())[0];\n[a.idle, typeof a.idleMs, a.idleMs >= 0, a.idleMs < 60000].join(' ')"),
                        js(
                                "const r = JSON.parse(api.stopAgent('sub-1'));\nconst a = JSON.parse(api.agents())[0];\n"
                                        + "[r.agent, r.status, r.open, r.message === undefined, a.status, a.open, a.idle, a.idleMs === undefined].join(' ')"),
                        js(
                                "const out = [];\ntry { api.messageAgent({agent: 'sub-1', message: 'more'}); out.push('sent') } catch (e) { out.push(e.message) }\n"
                                        + "out.push(JSON.parse(api.stopAgent({name: 'sub-1'})).message);\nout.join('\\n')"),
                        "done"),
                Map.of("sub-1", List.of("Read it.")))) {
            s.loop().turn("go", d -> {});
            log = s.logPath();
            assertTrue(resultOf(2).contains("true number true true"), resultOf(2));
            assertTrue(resultOf(3).contains("sub-1 done false true done false false true"), resultOf(3));
            assertTrue(resultOf(4).contains("sub-1 is closed (by stopAgent"), resultOf(4));
            assertTrue(resultOf(4).contains("sub-1 was already closed"), resultOf(4));
            assertFalse(s.runner().keepsIsolate("sub-1"), "its isolate is freed");
            assertFalse(s.subagentOpen("sub-1"));
        }
        var closed = of(log, "subagent.closed");
        assertEquals(1, closed.size(), "a second close emits nothing");
        assertEquals("sub-1", closed.getFirst().get("agent").asText());
        assertEquals("agent", closed.getFirst().get("by").asText());
        assertEquals("api.stopAgent", closed.getFirst().get("reason").asText());
    }

    /** AC-01: a running background subagent is stopped, as before, and stays open; a second stopAgent closes it. */
    @Test
    void aRunningOneIsStoppedFirst() throws Exception {
        try (Session s = open(
                List.of(
                        js(
                                "const a = JSON.parse(api.spawnAgent({task: 'spin', background: true})).agent;\n"
                                        + "const st = JSON.parse(api.stopAgent(a));\nconst row = JSON.parse(api.agents())[0];\n"
                                        + "const cl = JSON.parse(api.stopAgent(a));\n[st.status, row.open, cl.open, JSON.parse(api.agents())[0].open].join(' ')"),
                        "done"),
                Map.of("sub-1", List.of(js("while (true) {}"), "never")))) {
            s.loop().turn("go", d -> {});
            assertTrue(resultOf(1).contains("stopped true false false"), resultOf(1));
        }
    }

    /** AC-04: the agent can't close the subagent the user talks to, nor one the user started. */
    @Test
    void theUsersSubagentsStay() throws Exception {
        try (Session s = open(
                List.of(
                        js("JSON.parse(api.spawnAgent({task: 'one'})).reply"),
                        "done",
                        js(
                                "const out = [];\nfor (const n of ['sub-1', 'sub-2']) {\n"
                                        + "  try { api.stopAgent(n); out.push('closed ' + n) } catch (e) { out.push(e.message) }\n}\nout.join('\\n')"),
                        "done"),
                Map.of("sub-1", List.of("One."), "sub-2", List.of("Mine.")))) {
            s.loop().turn("go", d -> {});
            s.runner().startForUser(null, "do it");
            Await.until(
                    "the user's subagent to finish", () -> s.runningSubagents().isEmpty());
            s.attend("sub-1");
            s.loop().turn("again", d -> {});
            String r = resultOf(3);
            assertTrue(r.contains("the user is talking to sub-1"), r);
            assertTrue(r.contains("sub-2 was started by the user"), r);
            assertFalse(r.contains("closed sub-"), r);
            assertTrue(s.subagentOpen("sub-1") && s.subagentOpen("sub-2"));
        }
    }

    /** AC-06: the user closes one, or every idle one but the one they talk to. */
    @Test
    void theUserCloses() throws Exception {
        Path log;
        try (Session s = open(
                List.of(js("[1, 2, 3].map(i => JSON.parse(api.spawnAgent({task: 't' + i})).reply).join(' ')"), "done"),
                Map.of())) {
            s.loop().turn("go", d -> {});
            log = s.logPath();
            assertEquals("Closed sub-1.", s.closeSubagent("sub-1", "/close"));
            assertEquals("sub-1 was already closed", s.closeSubagent("sub-1", "/close"));
            s.attend("sub-3");
            IllegalArgumentException e =
                    assertThrows(IllegalArgumentException.class, () -> s.closeSubagent("sub-3", "browser"));
            assertTrue(e.getMessage().contains("you're talking to sub-3"), e.getMessage());
            assertEquals(List.of("sub-2"), s.closeIdleSubagents("/close idle"));
            assertTrue(s.subagentOpen("sub-3"), "the one the user talks to stays");
            assertEquals(List.of(), s.closeIdleSubagents("/close idle"));
            assertThrows(IllegalArgumentException.class, () -> s.closeSubagent("sub-9", "/close"));
        }
        var closed = of(log, "subagent.closed");
        assertEquals(
                List.of("sub-1", "sub-2"),
                closed.stream().map(x -> x.get("agent").asText()).toList());
        assertTrue(closed.stream().allMatch(x -> x.get("by").asText().equals("user")));
        assertEquals("/close idle", closed.get(1).get("reason").asText());
    }

    /** AC-06: a running subagent isn't closed by the user; /stop stops it. */
    @Test
    void theUserCantCloseARunningOne() throws Exception {
        try (Session s = open(
                List.of(js("JSON.parse(api.spawnAgent({task: 'spin', background: true})).status"), "Started."),
                Map.of("sub-1", List.of(js("while (true) {}"), "never")))) {
            s.loop().turn("go", d -> {});
            IllegalArgumentException e =
                    assertThrows(IllegalArgumentException.class, () -> s.closeSubagent("sub-1", "/close"));
            assertTrue(e.getMessage().contains("sub-1 is running; /stop sub-1 stops it"), e.getMessage());
            assertTrue(s.stopSubagent("sub-1"));
        }
    }
}
