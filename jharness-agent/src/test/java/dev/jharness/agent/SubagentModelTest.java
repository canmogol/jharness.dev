package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 140: the model a subagent runs, resolved at its start, in its state and its {@code subagent.started} event. */
class SubagentModelTest {

    @TempDir
    Path tmp;

    static final String SETTINGS = """
            {"model": "local", "models": {
              "local": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:1/v1", "model": "qwen"},
              "big": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:1/v1", "model": "big-model"}}}""";

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private Session open(List<String> mainReplies, boolean fakeSubs) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path rev = Files.createDirectories(ws.resolve(".jharness/agents/rev"));
        Files.writeString(rev.resolve("agent.json"), "{\"description\": \"Reviews.\", \"model\": \"big\"}");
        Session s = Session.open(
                home,
                ws,
                Settings.parse(SETTINGS, "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(true),
                (bus, turns) -> ReplayProvider.ofReplies(mainReplies, bus, turns));
        if (fakeSubs) {
            Map<String, ReplayProvider> subs = new ConcurrentHashMap<>();
            s.runner().testProviders =
                    t -> subs.computeIfAbsent(t.agent(), n -> ReplayProvider.ofReplies(List.of("ok"), s.bus(), t));
        }
        return s;
    }

    private static Session.Subagent sub(Session s, String name) {
        return s.subagents().stream()
                .filter(a -> a.name().equals(name))
                .findFirst()
                .orElseThrow();
    }

    /** AC-01, AC-03: inherited, custom agent and explicit profile; main's later /model relabels none of them. */
    @Test
    void eachSubagentKeepsTheModelItStartedWith() throws Exception {
        try (Session s = open(
                List.of(
                        js(
                                "api.spawnAgent('a');\napi.spawnAgent({task: 'b', agent: 'rev'});\napi.spawnAgent({task: 'c', model: 'big'}); 'ok'"),
                        "done"),
                true)) {
            s.runner().profile("local");
            s.loop().turn("go", d -> {});
            assertEquals("local", sub(s, "sub-1").model(), "inherits main's profile");
            assertEquals("big", sub(s, "sub-2").model(), "the custom agent's profile");
            assertEquals("big", sub(s, "sub-3").model(), "the profile spawnAgent named");
            assertEquals("replay", sub(s, "sub-1").modelId(), "the model id its provider calls");
            s.runner().profile("big"); // what /model big does for subagents
            assertEquals("local", sub(s, "sub-1").model(), "a finished subagent keeps its model");
            List<JsonNode> started = SessionLog.read(s.logPath()).stream()
                    .filter(e -> e.get("type").asText().equals("subagent.started"))
                    .toList();
            assertEquals(
                    List.of("local", "big", "big"),
                    started.stream().map(e -> e.get("model").asText()).toList());
            assertTrue(started.stream().allMatch(e -> e.get("modelId").asText().equals("replay")), started.toString());
            String agents = s.runner().agents();
            assertTrue(agents.contains("\"model\":\"local\",\"modelId\":\"replay\""), agents);
        }
    }

    /** AC-01: without a test provider, the profile's own model id, as the header names it. */
    @Test
    void theProfilesModelIdIsResolved() throws Exception {
        try (Session s = open(
                List.of(js("try { api.spawnAgent({task: 'c', model: 'big'}); } catch (e) {} 'ok'"), "done"), false)) {
            s.loop().turn("go", d -> {});
            assertEquals("big", sub(s, "sub-1").model());
            assertEquals("big-model", sub(s, "sub-1").modelId());
            JsonNode started = SessionLog.read(s.logPath()).stream()
                    .filter(e -> e.get("type").asText().equals("subagent.started"))
                    .findFirst()
                    .orElseThrow();
            assertEquals("big-model", started.get("modelId").asText());
        }
    }

    private static long selectorThreads() {
        return Thread.getAllStackTraces().keySet().stream()
                .filter(t -> t.isAlive() && t.getName().endsWith("SelectorManager"))
                .count();
    }

    /**
     * Spec 169: a subagent on its own profile builds its own model client, and closing the subagent shuts it down; before,
     * each kept a selector thread and file descriptors until a garbage collection, so the load test's rounds of 16
     * subagents left hundreds of both.
     */
    @Test
    void aClosedSubagentsModelClientIsShutDown() throws Exception {
        long before = selectorThreads();
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        // No retries: each subagent's call to the closed port fails at once.
        String settings = "{\"model\": \"local\", \"models\": {\"local\": {\"provider\": \"openai-compatible\", "
                + "\"baseUrl\": \"http://127.0.0.1:1/v1\", \"model\": \"qwen\", \"retries\": 0}}}";
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(true),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of(
                                js(
                                        "for (let i = 0; i < 8; i++) { try { api.spawnAgent('t' + i); } catch (e) {} }\n'ok'"),
                                "done"),
                        bus,
                        turns))) {
            s.runner().profile("local");
            s.loop().turn("go", d -> {});
            assertEquals(8, s.subagents().size());
        }
        dev.jharness.testing.Await.until(
                "the subagents' model clients ended",
                java.time.Duration.ofSeconds(10),
                () -> selectorThreads() <= before + 1);
    }
}
