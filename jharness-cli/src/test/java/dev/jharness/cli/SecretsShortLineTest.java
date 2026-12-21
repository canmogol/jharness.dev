package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.EventLevel;
import dev.jharness.events.Json;
import org.junit.jupiter.api.Test;

/** Spec 193 (review R3): {@code secrets.short} shows at every level, as one line that names the secrets and nothing else. */
class SecretsShortLineTest {

    @Test
    void theLineNamesTheSecretsAndShowsAtEveryLevel() {
        var body = Json.parse("{\"names\": [\"GH_TOKEN\", \"MCP_PIN\"], \"minLength\": 4}");
        assertEquals(
                "secrets too short to hide in output (under 4 characters): GH_TOKEN, MCP_PIN; use longer ones",
                EventPrinter.shortSecrets(body));
        assertEquals("none", EventLevel.of("main", "secrets.short", body));
    }
}
