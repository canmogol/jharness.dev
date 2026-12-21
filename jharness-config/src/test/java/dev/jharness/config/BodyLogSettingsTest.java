package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 206 (D-235): {@code logBodies} is off by default, and only the user's own settings or the flag turn it on. */
class BodyLogSettingsTest {

    @TempDir
    Path tmp;

    private static Settings parse(String profile) throws ConfigException {
        return Settings.parse(
                "{\"model\":\"p\",\"models\":{\"p\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://localhost:1/v1\","
                        + "\"model\":\"m\"" + profile + "}}}",
                "test");
    }

    @Test
    void offByDefault() throws Exception {
        assertFalse(parse("").models().resolve("p").logBodies());
        assertFalse(parse("").models().allBodiesLogged());
        assertFalse(new ModelProfile("x", ModelProfile.ANTHROPIC, "https://a", "m", "K", 10, null).logBodies());
    }

    @Test
    void aProfileTurnsItOn() throws Exception {
        assertTrue(parse(",\"logBodies\":true").models().resolve("p").logBodies());
        assertFalse(parse(",\"logBodies\":false").models().resolve("p").logBodies());
    }

    @Test
    void anyOtherValueIsAnErrorNamingTheProfile() {
        for (String bad : new String[] {"\"true\"", "1", "null", "{}", "[]"}) {
            ConfigException e = assertThrows(ConfigException.class, () -> parse(",\"logBodies\":" + bad), bad);
            assertTrue(e.getMessage().contains("models.p.logBodies: expected true or false"), e.getMessage());
        }
    }

    @Test
    void theFlagTurnsItOnForEveryProfile() throws Exception {
        Settings s = Settings.parse(
                "{\"models\":{\"a\":{\"provider\":\"anthropic\",\"model\":\"c\"},"
                        + "\"b\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://localhost:1/v1\",\"model\":\"m\"}}}",
                "t");
        ModelProfiles all = s.models().logAllBodies();
        assertTrue(all.allBodiesLogged());
        assertTrue(all.resolve("a").logBodies());
        assertTrue(all.resolve("b").logBodies());
        assertFalse(s.models().resolve("a").logBodies(), "the settings themselves are unchanged");
        Settings with = s.withModels(all);
        assertTrue(with.models().resolve("b").logBodies());
        assertEquals(s.agent(), with.agent());
        assertEquals(s.reviewer(), with.reviewer());
    }

    @Test
    void aProjectsSettingsCantTurnItOn() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home/.jharness")).getParent();
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        Files.writeString(Settings.userFile(home), """
                {"model":"local",
                 "models":{"local":{"provider":"openai-compatible","baseUrl":"http://localhost:11434/v1","model":"qwen"},
                           "mine":{"provider":"openai-compatible","baseUrl":"http://localhost:11434/v1","model":"q","logBodies":true}}}
                """);
        Files.writeString(Settings.projectFile(ws), """
                {"models":{"local":{"logBodies":true},
                           "theirs":{"provider":"openai-compatible","baseUrl":"http://localhost:2/v1","model":"x","logBodies":true},
                           "mine":{"logBodies":false}}}
                """);
        for (boolean trusted : new boolean[] {true, false}) {
            Settings.Layered l = Settings.layered(home, ws, trusted, null);
            assertFalse(l.settings().models().resolve("local").logBodies(), "trusted=" + trusted);
            assertTrue(l.settings().models().resolve("mine").logBodies(), "a project can't turn the user's off either");
            if (trusted) {
                assertFalse(l.settings().models().resolve("theirs").logBodies());
                assertTrue(
                        l.ignored()
                                .containsAll(java.util.List.of(
                                        "models.local.logBodies", "models.theirs.logBodies", "models.mine.logBodies")),
                        l.ignored().toString());
            }
        }
    }
}
