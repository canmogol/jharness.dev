package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.ModelProfile;
import dev.jharness.config.Settings;
import org.junit.jupiter.api.Test;

/** Spec 205, AC-05: {@code /model} and the banner show a Claude profile's cache TTL. */
class PromptCacheTtlLinesTest {

    @Test
    void modelRowsAndBannerNameTheTtl() throws Exception {
        Settings s = Settings.parse(
                "{\"models\":{"
                        + "\"hour\":{\"provider\":\"anthropic\",\"model\":\"claude-opus-5-5\",\"promptCacheTtl\":\"1h\"},"
                        + "\"five\":{\"provider\":\"anthropic\",\"model\":\"claude-opus-5-5\"},"
                        + "\"off\":{\"provider\":\"anthropic\",\"model\":\"c\",\"promptCache\":false,\"promptCacheTtl\":\"1h\"},"
                        + "\"local\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"q\"}}}",
                "t");
        ModelProfile hour = s.models().resolve("hour");
        assertEquals(
                "* hour  anthropic  claude-opus-5-5  prompt cache 1h", CommandRouter.profileLine("hour", hour, true));
        assertEquals(
                "  five  anthropic  claude-opus-5-5  prompt cache 5m",
                CommandRouter.profileLine("five", s.models().resolve("five"), false));
        assertEquals(
                "  off  anthropic  c",
                CommandRouter.profileLine("off", s.models().resolve("off"), false),
                "the cache is off");
        assertEquals(
                "  local  openai-compatible  q",
                CommandRouter.profileLine("local", s.models().resolve("local"), false));
        assertEquals(" (prompt cache 1h)", CommandRouter.cacheNote("1h"));
        assertEquals("", CommandRouter.cacheNote(null));
    }
}
