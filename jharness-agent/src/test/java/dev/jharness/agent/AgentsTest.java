package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 080: custom agents the model writes, and follow-ups for idle subagents. */
class AgentsTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    ReplayProvider main;
    final Map<String, ReplayProvider> subs = new ConcurrentHashMap<>();
    final List<Operation> asked = new ArrayList<>();
    Prompter.Answer answer = Prompter.Answer.ONCE;

    private Session open(
            String settings,
            boolean trusted,
            AgentDefinition agent,
            List<String> mainReplies,
            Map<String, List<String>> subReplies)
            throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Session s = Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> {
                            synchronized (asked) {
                                asked.add(op);
                            }
                            return answer;
                        })
                        .trusted(trusted)
                        .agent(agent),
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

    /** AC-01 to AC-03: a saved agent always asks, works at once, lists, is replaced whole and deleted where it is. */
    @Test
    void theModelWritesAgents() throws Exception {
        Path log;
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"auto\"}}",
                true,
                null,
                List.of(
                        js(
                                "api.saveAgent({name: 'reviewer', description: 'Reviews changes.', prompt: 'Be strict.', tools: ['readFile', 'grep'], maxSteps: 5})"),
                        js(
                                "const l = JSON.parse(api.customAgents());\nl.agents.map(a => [a.name, a.scope, a.tools.join('+'), a.maxSteps, a.prompt].join(' ')).join('\\n')"),
                        js("JSON.parse(api.spawnAgent({task: 'look', agent: 'reviewer'})).reply"),
                        js("api.saveAgent({name: 'reviewer', description: 'Reviews changes, gently.'})"),
                        js("api.deleteAgent('reviewer')"),
                        "done"),
                Map.of("sub-1", List.of("Looked.")))) {
            s.loop().turn("go", d -> {});
            log = s.logPath();
            assertTrue(
                    resultOf(1).contains("\"change\":\"saved\"") && resultOf(1).contains(".jharness/agents/reviewer/"),
                    resultOf(1));
            Operation q = asked.getFirst();
            assertEquals(Operation.Kind.CONFIG, q.kind(), "auto mode still asks");
            assertEquals("save the agent reviewer (.jharness/agents/reviewer/)", q.summary());
            String shown = q.detail().path("text").asText();
            assertTrue(
                    shown.contains("agent.json:")
                            && shown.contains("\"maxSteps\" : 5")
                            && shown.contains("prompt.md:\nBe strict."),
                    shown);
            assertTrue(resultOf(2).contains("reviewer project grep+help+readContext+readFile 5 true"), resultOf(2));
            assertTrue(resultOf(3).contains("Looked."), resultOf(3));
            ChatRequest sub = subs.get("sub-1").requests().getFirst();
            assertTrue(
                    sub.system().contains("Be strict.") && sub.system().contains("Reviews changes."),
                    "the saved agent ran at once");
            assertTrue(resultOf(4).contains("\"change\":\"replaced\""), resultOf(4));
            String replaced = asked.stream()
                    .filter(o -> o.kind() == Operation.Kind.CONFIG)
                    .toList()
                    .get(1)
                    .detail()
                    .path("text")
                    .asText();
            assertTrue(
                    replaced.contains("gently") && !replaced.contains("prompt.md"),
                    "the request is the whole agent: " + replaced);
            assertTrue(resultOf(5).contains("\"change\":\"deleted\""), resultOf(5));
            assertFalse(Files.exists(ws.resolve(".jharness/agents/reviewer")), "the empty folder is gone");
            assertEquals(
                    3,
                    asked.stream()
                            .filter(o -> o.kind() == Operation.Kind.CONFIG)
                            .count());
        }
        var changes = of(log, "agent.changed");
        assertEquals(
                List.of("saved", "replaced", "deleted"),
                changes.stream().map(e -> e.get("change").asText()).toList());
    }

    /** AC-02: bad requests never ask; an untrusted project can't save project agents; no means no files; plan mode refuses. */
    @Test
    void refusedChanges() throws Exception {
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"auto\"}}",
                true,
                null,
                List.of(
                        js(
                                "const out = [];\nfor (const q of [{name: 'Bad', description: 'd'}, {name: 'a', description: 'd', color: 'red'}, {name: 'a'},\n"
                                        + " {name: 'a', description: 'd', tools: ['shell']}, {name: 'a', description: 'd', model: 'nope'},\n"
                                        + " {name: 'a', description: 'd', maxSteps: 0}, {name: 'a', description: 'd', scope: 'team'}]) {\n"
                                        + "  try { api.saveAgent(q); out.push('saved'); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                        js("try { api.deleteAgent('nothing') } catch (e) { e.message }"),
                        "done"),
                Map.of())) {
            s.loop().turn("go", d -> {});
            String bad = resultOf(1);
            assertFalse(bad.contains("saved"), bad);
            assertTrue(
                    bad.contains("lower-case letters")
                            && bad.contains("unknown field \"color\"")
                            && bad.contains("\"description\" says")
                            && bad.contains("is not an api method")
                            && bad.contains("isn't a model profile")
                            && bad.contains("\"maxSteps\" must be")
                            && bad.contains("project or user"),
                    bad);
            assertTrue(resultOf(2).contains("there is no agent nothing"), resultOf(2));
            assertTrue(asked.isEmpty(), "nothing asked for bad requests");
        }
        answer = Prompter.Answer.DENY;
        try (Session s = open(
                "{}",
                false,
                null,
                List.of(
                        js(
                                "const out = [];\nfor (const q of [{name: 'a', description: 'd'}, {name: 'a', description: 'd', scope: 'user'}]) {\n"
                                        + "  try { out.push(api.saveAgent(q)); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                        "done"),
                Map.of())) {
            s.loop().turn("go", d -> {});
            assertTrue(
                    resultOf(1).contains("isn't trusted") && resultOf(1).contains("denied by the user"), resultOf(1));
            assertFalse(Files.exists(home.resolve(".jharness/agents/a")));
        }
        answer = Prompter.Answer.ONCE;
        try (Session s = open(
                "{}",
                true,
                null,
                List.of(js("try { api.saveAgent({name: 'b', description: 'd'}) } catch (e) { e.message }"), "done"),
                Map.of())) {
            s.togglePlanMode();
            asked.clear();
            s.loop().turn("plan", d -> {});
            assertTrue(resultOf(1).contains("plan mode"), resultOf(1));
            assertTrue(asked.isEmpty());
        }
    }

    /** AC-02: an agent limited to some api methods can't save an agent with more, or with all. */
    @Test
    void agentsOnlyNarrow() throws Exception {
        Path root = Files.createDirectories(tmp.resolve("home/.jharness/agents/writer"));
        Files.writeString(
                root.resolve("agent.json"),
                "{\"description\":\"writes agents\",\"tools\":[\"readFile\",\"saveAgent\",\"customAgents\"]}");
        Files.createDirectories(tmp.resolve("ws"));
        AgentDefinition writer = AgentDefinition.resolve(tmp.resolve("home"), tmp.resolve("ws"), true, "writer");
        try (Session s = open(
                "{}",
                true,
                writer,
                List.of(
                        js(
                                "const out = [];\nfor (const q of [{name: 'a', description: 'd'}, {name: 'a', description: 'd', tools: ['readFile', 'writeFile']},"
                                        + " {name: 'a', description: 'd', tools: ['readFile'], scope: 'user'}]) {\n"
                                        + "  try { out.push(api.saveAgent(q)); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                        "done"),
                Map.of())) {
            s.loop().turn("go", d -> {});
            String r = resultOf(1);
            assertTrue(r.contains("must list its \"tools\", within yours"), r);
            assertTrue(r.contains("an agent can't use api methods you can't: writeFile"), r);
            assertTrue(r.contains("\"change\":\"saved\""), "a narrower one is fine: " + r);
            assertEquals(1, asked.size());
        }
    }

    /** AC-04, AC-05: a foreground subagent takes a follow-up in its own conversation; api.agents says what can be continued. */
    @Test
    void aFollowUpKeepsTheConversation() throws Exception {
        Path log;
        try (Session s = open(
                "{}",
                true,
                null,
                List.of(
                        js("JSON.parse(api.spawnAgent({task: 'read a.txt'})).reply"),
                        js(
                                "const a = JSON.parse(api.agents())[0];\n[a.agent, a.status, a.open, a.idle, a.by, a.contextTokens > 0].join(' ')"),
                        js(
                                "const r = JSON.parse(api.messageAgent({agent: 'sub-1', message: 'now count its letters'}));\n[r.agent, r.status, r.steps, r.reply].join(' ')"),
                        js("JSON.parse(api.agents())[0].steps"),
                        "done"),
                Map.of("sub-1", List.of(js("api.readFile('a.txt')"), "It says old.", "Three letters.")))) {
            Files.writeString(ws.resolve("a.txt"), "old");
            s.loop().turn("go", d -> {});
            log = s.logPath();
            assertTrue(resultOf(1).contains("It says old."), resultOf(1));
            assertTrue(resultOf(2).contains("sub-1 done true true agent true"), resultOf(2));
            assertTrue(resultOf(3).contains("sub-1 done 0 Three letters."), resultOf(3));
            ChatRequest follow = subs.get("sub-1").requests().getLast();
            assertTrue(
                    follow.messages().stream().anyMatch(m -> m.content().contains("read a.txt")),
                    "the old conversation is kept");
            assertTrue(
                    follow.messages()
                            .getLast()
                            .content()
                            .startsWith(SubagentRunner.FROM_AGENT + "now count its letters"),
                    follow.messages().getLast().content());
            assertTrue(resultOf(4).contains("1"), "steps add up: " + resultOf(4));
        }
        var cont = of(log, "subagent.continued");
        assertEquals(1, cont.size());
        assertEquals("sub-1", cont.getFirst().get("agent").asText());
        assertFalse(cont.getFirst().get("background").asBoolean());
        assertEquals(2, of(log, "subagent.completed").size());
    }

    /** AC-04: a background subagent's follow-up runs in the background, and its reply is delivered like any background reply. */
    @Test
    void aBackgroundFollowUp() throws Exception {
        try (Session s = open(
                "{}",
                true,
                null,
                List.of(
                        js("JSON.parse(api.spawnAgent({task: 'scan', background: true})).status"),
                        "Started.",
                        js("JSON.parse(api.messageAgent({agent: 'sub-1', message: 'scan again'})).status"),
                        "Asked again.",
                        "Got it."),
                Map.of("sub-1", List.of("First scan.", "Second scan.")))) {
            s.loop().turn("go", d -> {});
            assertTrue(s.awaitFinished());
            s.deliveryTurn(d -> {});
            assertTrue(resultOf(2).contains("sub-1 (done after 0 steps): First scan."), resultOf(2));
            assertTrue(resultOf(3).contains("running"), resultOf(3));
            assertTrue(s.awaitFinished());
            assertTrue(s.deliveryPending(), "the follow-up's reply waits for the main agent");
            s.deliveryTurn(d -> {});
            assertTrue(resultOf(4).contains("Second scan."), resultOf(4));
        }
    }

    /**
     * Security review of spec 128: a background subagent's network question goes where its other questions go (here no one
     * can answer, so it is refused), not to the terminal as the main agent's.
     */
    @Test
    void aBackgroundSubagentsNetworkQuestionIsNotAskedAsMains() throws Exception {
        try (Session s = open(
                "{}",
                true,
                null,
                List.of(
                        js("JSON.parse(api.spawnAgent({task: 'get', background: true})).status"),
                        "Started.",
                        "Got it."),
                Map.of(
                        "sub-1",
                        List.of(
                                js(
                                        "try { api.http({url: 'http://203.0.113.5/'}); 'sent' } catch (e) { 'err:' + e.message }"),
                                "Done.")))) {
            s.loop().turn("go", d -> {});
            assertTrue(s.awaitFinished());
        }
        synchronized (asked) {
            assertTrue(
                    asked.stream().noneMatch(op -> op.api().equals("network")), "asked as main's question: " + asked);
        }
    }

    /** AC-04: unknown, running-limit, user-started, per-turn limit and missing fields are refused. */
    @Test
    void refusedFollowUps() throws Exception {
        try (Session s = open(
                "{\"agent\":{\"subagentsPerTurn\":1}}",
                true,
                null,
                List.of(
                        js("JSON.parse(api.spawnAgent({task: 'one'})).reply"),
                        js(
                                "const out = [];\nfor (const q of [{agent: 'sub-9', message: 'x'}, {agent: 'sub-1'}, {agent: 'sub-1', message: 'x', extra: 1},"
                                        + " {agent: 'sub-1', message: 'x'}]) {\n"
                                        + "  try { out.push(api.messageAgent(q)); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                        "done",
                        js("try { api.messageAgent({agent: 'sub-2', message: 'x'}) } catch (e) { e.message }"),
                        "done"),
                Map.of("sub-1", List.of("One."), "sub-2", List.of("Mine.")))) {
            s.loop().turn("go", d -> {});
            String r = resultOf(2);
            assertTrue(
                    r.contains("no subagent sub-9")
                            && r.contains("needs a \"message\"")
                            && r.contains("does not take \"extra\"")
                            && r.contains("already started or continued 1 subagents"),
                    r);
            s.runner().startForUser(null, "do it");
            Await.until(
                    "the user's subagent to finish", () -> s.runningSubagents().isEmpty());
            assertTrue(s.runningSubagents().isEmpty(), "the user's subagent finished");
            s.loop().turn("again", d -> {});
            assertTrue(resultOf(4).contains("started by the user"), resultOf(4));
        }
    }
}
