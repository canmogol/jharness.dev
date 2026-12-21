package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.llm.ChatReply;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelException;
import dev.jharness.llm.ModelProvider;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 205, AC-05: {@code session.started} and {@code session.model_changed} carry a Claude profile's cache TTL. */
class PromptCacheTtlEventsTest {

    @TempDir
    Path tmp;

    /** A replayed model that says it marks the 1-hour cache, as a Claude profile with {@code promptCacheTtl: "1h"} does. */
    private static ModelProvider oneHour(ModelProvider inner) {
        return new ModelProvider() {
            @Override
            public String provider() {
                return "anthropic";
            }

            @Override
            public String model() {
                return "claude-opus-5-5";
            }

            @Override
            public ChatReply stream(ChatRequest request, Consumer<String> onDelta) throws ModelException {
                return inner.stream(request, onDelta);
            }

            @Override
            public String cacheTtl() {
                return "1h";
            }
        };
    }

    @Test
    void startAndSwitchNameTheTtl() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Settings s = Settings.parse(
                "{\"model\":\"hour\",\"models\":{"
                        + "\"hour\":{\"provider\":\"anthropic\",\"model\":\"claude-opus-5-5\",\"promptCacheTtl\":\"1h\",\"apiKeyEnv\":\"NOPE_KEY\"},"
                        + "\"five\":{\"provider\":\"anthropic\",\"model\":\"claude-opus-5-5\",\"apiKeyEnv\":\"NOPE_KEY\"},"
                        + "\"off\":{\"provider\":\"anthropic\",\"model\":\"c\",\"promptCache\":false,\"apiKeyEnv\":\"NOPE_KEY\"},"
                        + "\"local\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"q\"}}}",
                "t");
        List<Event> events = new ArrayList<>();
        try (Session session = Session.open(
                tmp.resolve("home"),
                ws,
                s,
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) -> oneHour(ReplayProvider.ofReplies(List.of("hello"), bus, turns)))) {
            session.bus().subscribe(events::add);
            JsonNode started = Files.readAllLines(session.logPath()).stream()
                    .map(Json::parse)
                    .filter(n -> n.path("type").asText().equals("session.started"))
                    .findFirst()
                    .orElseThrow();
            assertEquals("1h", started.path("promptCacheTtl").asText());
            for (String[] c : new String[][] {{"five", "5m"}, {"hour", "1h"}, {"off", null}, {"local", null}}) {
                events.clear();
                session.switchModel(c[0]);
                var changed = events.stream()
                        .filter(x -> x.type().equals("session.model_changed"))
                        .findFirst()
                        .orElseThrow()
                        .body();
                if (c[1] == null) {
                    assertFalse(changed.has("promptCacheTtl"), c[0]);
                } else {
                    assertEquals(c[1], changed.path("promptCacheTtl").asText(), c[0]);
                }
            }
        }
    }
}
