package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 072: the user starts a custom agent in the background; its reply is the user's, never the main agent's. */
class StartAgentTest {

    @TempDir
    Path tmp;

    @Test
    void aUserStartedAgentsReplyStaysWithTheUser() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path a = Files.createDirectories(home.resolve(".jharness/agents/jack"));
        Files.writeString(a.resolve("agent.json"), "{\"description\":\"checks things\",\"mode\":\"plan\"}");
        Path b = Files.createDirectories(home.resolve(".jharness/agents/Broken"));
        Files.writeString(b.resolve("agent.json"), "{}");
        ReplayProvider[] replay = new ReplayProvider[1];
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse("{\"agent\": {\"subagentsRunning\": 1}}", "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).interactive(true),
                (bus, turns) ->
                        replay[0] = ReplayProvider.ofReplies(List.of("Jack checked everything."), bus, turns))) {
            log = s.logPath();
            assertEquals(
                    java.util.Map.of("jack", "checks things"),
                    java.util.Map.copyOf(s.customAgents()),
                    "only valid agents");
            String name = s.startAgent("jack", "check the build");
            assertEquals("sub-1", name);
            Await.until("the subagent's reply", () -> s.subagentReply(name) != null);
            assertEquals("Jack checked everything.", s.subagentReply(name));
            assertEquals("plan", s.subagents().getFirst().mode(), "its own mode applies");
            assertFalse(s.runner().deliveryPending(), "nothing for the main agent");
            assertEquals("", s.runner().drainFinished(), "never delivered");
            assertTrue(assertThrows(IllegalArgumentException.class, () -> s.startAgent("nobody", "x"))
                    .getMessage()
                    .contains("nobody"));
        }
        var started = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("subagent.started"))
                .toList();
        assertEquals("user", started.getFirst().get("by").asText());
        assertEquals("jack", started.getFirst().get("customAgent").asText());
        assertTrue(SessionLog.read(log).stream()
                .noneMatch(e -> e.get("type").asText().equals("subagent.delivered")));
    }
}
