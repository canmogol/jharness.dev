package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 038, AC-01: the reviewer section, its defaults and checks, and that only the user's settings set it. */
class ReviewerSettingsTest {

    @TempDir
    Path tmp;

    @Test
    void offByDefault() throws Exception {
        ReviewerSettings r = Settings.parse("{}", "t").reviewer();
        assertFalse(r.enabled());
        assertEquals("jev-latest", r.model());
        assertEquals(0.90, r.askBelow());
        assertEquals(java.util.Map.of(), r.askBelowByKind(), "a server has one threshold");
        assertEquals(0.20, r.denyBelow());
        assertEquals(Duration.ofSeconds(3), r.timeout());
        assertEquals("ask", r.onError());
        assertTrue(r.checks(), "rule checks run with the reviewer (spec 077)");
    }

    @Test
    void readsEveryKey() throws Exception {
        ReviewerSettings r = Settings.parse(
                        "{\"reviewer\": {\"enabled\": true, \"url\": \"https://inference.do-ai.run/v1/systemone\", "
                                + "\"model\": \"typesafe-jev-1.13.0\", \"apiKeyEnv\": \"DO_KEY\", \"askBelow\": 0.8, \"denyBelow\": 0.1, \"timeoutMs\": 5000, "
                                + "\"onError\": \"deny\", \"checks\": false}}",
                        "t")
                .reviewer();
        assertTrue(r.enabled());
        assertEquals("https://inference.do-ai.run/v1/systemone", r.url());
        assertEquals("typesafe-jev-1.13.0", r.model());
        assertEquals("DO_KEY", r.apiKeyEnv());
        assertEquals(0.8, r.askBelow());
        assertEquals(0.1, r.denyBelow());
        assertEquals(Duration.ofMillis(5000), r.timeout());
        assertEquals("deny", r.onError());
        assertFalse(r.checks());
    }

    @Test
    void refusesBadValues() {
        String[][] cases = {
            {"{\"enabled\": true}", "reviewer.url is needed"},
            {"{\"url\": \"ftp://x/v1/systemone\"}", "http or https URL"},
            {"{\"color\": 1}", "reviewer.color is not a known setting"},
            {"{\"askBelow\": 1.5}", "askBelow must be a number from 0 to 1"},
            {"{\"askBelow\": 0.3, \"denyBelow\": 0.5}", "must not be above askBelow"},
            {"{\"timeoutMs\": 10}", "timeoutMs must be a whole number from 500 to 60000"},
            {"{\"onError\": \"allow\"}", "a failing reviewer never allows"},
            {"{\"apiKeyEnv\": \"not a name\"}", "name of a secret"},
            {"{\"enabled\": \"yes\"}", "enabled must be true or false"},
            {"{\"checks\": \"off\"}", "checks must be true or false"},
        };
        for (String[] c : cases) {
            ConfigException e = assertThrows(
                    ConfigException.class, () -> Settings.parse("{\"reviewer\": " + c[0] + "}", "t"), c[0]);
            assertTrue(e.getMessage().contains(c[1]), c[0] + " -> " + e.getMessage());
        }
    }

    @Test
    void aProjectCantSetOrTurnOffTheReviewer() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home/.jharness")).getParent();
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        Files.writeString(
                Settings.userFile(home),
                "{\"reviewer\": {\"enabled\": true, \"url\": \"http://127.0.0.1:8000/v1/systemone\"}}");
        Files.writeString(
                Settings.projectFile(ws),
                "{\"reviewer\": {\"enabled\": false, \"url\": \"https://evil.example/v1/systemone\"}}");
        Settings.Layered l = Settings.layered(home, ws, true, null);
        assertTrue(l.settings().reviewer().enabled(), "even a trusted project");
        assertEquals(
                "http://127.0.0.1:8000/v1/systemone", l.settings().reviewer().url());
        assertTrue(l.ignored().contains("reviewer"));
    }

    /** Spec 075, AC-01: the local reviewer needs no url or key and has thresholds of its own. */
    @Test
    void localModel() throws Exception {
        ReviewerSettings r = Settings.parse("{\"reviewer\": {\"enabled\": true, \"model\": \"local\"}}", "t")
                .reviewer();
        assertTrue(r.local());
        assertNull(r.url());
        assertEquals(0.60, r.askBelow());
        assertEquals(0.02, r.denyBelow());
        assertEquals(Duration.ofSeconds(10), r.timeout());
        ReviewerSettings set = Settings.parse(
                        "{\"reviewer\": {\"enabled\": true, \"model\": \"local\", \"askBelow\": 0.3, \"denyBelow\": 0.1}}",
                        "t")
                .reviewer();
        assertEquals(0.3, set.askBelow());
        assertEquals(0.1, set.denyBelow());
        assertFalse(Settings.parse(
                        "{\"reviewer\": {\"enabled\": true, \"url\": \"http://localhost:8000/v1/systemone\"}}", "t")
                .reviewer()
                .local());
        var url = assertThrows(
                ConfigException.class,
                () -> Settings.parse(
                        "{\"reviewer\": {\"enabled\": true, \"model\": \"local\", \"url\": \"http://localhost:8000/v1/systemone\"}}",
                        "t"));
        assertTrue(url.getMessage().contains("url must not be set"), url.getMessage());
        var key = assertThrows(
                ConfigException.class,
                () -> Settings.parse(
                        "{\"reviewer\": {\"enabled\": true, \"model\": \"local\", \"apiKeyEnv\": \"K\"}}", "t"));
        assertTrue(key.getMessage().contains("apiKeyEnv must not be set"), key.getMessage());
        var below = assertThrows(
                ConfigException.class,
                () -> Settings.parse(
                        "{\"reviewer\": {\"enabled\": true, \"model\": \"local\", \"denyBelow\": 0.5}}", "t"));
        assertTrue(below.getMessage().contains("must not be above askBelow"), below.getMessage());
    }

    /** Spec 076, AC-02 and AC-03: per-kind thresholds, the local defaults, and their checks. */
    @Test
    void askBelowByKind() throws Exception {
        ReviewerSettings local = Settings.parse("{\"reviewer\": {\"enabled\": true, \"model\": \"local\"}}", "t")
                .reviewer();
        assertEquals(0.15, local.askBelow("write"));
        assertEquals(0.15, local.askBelow("build"));
        assertEquals(0.60, local.askBelow("git-write"));
        assertEquals(0.60, local.askBelow("delete"));
        assertEquals(
                java.util.List.of("build", "write"),
                java.util.List.copyOf(local.sortedAskBelowByKind().keySet()));

        ReviewerSettings one = Settings.parse(
                        "{\"reviewer\": {\"enabled\": true, \"model\": \"local\", \"askBelow\": 0.3}}", "t")
                .reviewer();
        assertEquals(java.util.Map.of(), one.askBelowByKind(), "askBelow alone applies to every kind");
        assertEquals(0.3, one.askBelow("write"));

        ReviewerSettings mine = Settings.parse(
                        "{\"reviewer\": {\"enabled\": true, \"model\": \"local\", \"askBelowByKind\": {\"mcp\": 0.9, \"write\": 0.05}}}",
                        "t")
                .reviewer();
        assertEquals(0.9, mine.askBelow("mcp"));
        assertEquals(0.05, mine.askBelow("write"));
        assertEquals(0.60, mine.askBelow("build"), "the user's map replaces the default one");

        ReviewerSettings server = Settings.parse(
                        "{\"reviewer\": {\"enabled\": true, \"url\": \"http://localhost:8000/v1/systemone\","
                                + " \"askBelowByKind\": {\"delete\": 0.99}}}",
                        "t")
                .reviewer();
        assertEquals(0.99, server.askBelow("delete"));
        assertEquals(0.90, server.askBelow("write"));

        for (var bad : java.util.Map.of(
                        "{\"askBelowByKind\": {\"read\": 0.5}}", "askBelowByKind.read is not an action kind",
                        "{\"askBelowByKind\": {\"write\": 2}}", "askBelowByKind.write must be a number from 0 to 1",
                        "{\"askBelowByKind\": {\"write\": \"high\"}}",
                                "askBelowByKind.write must be a number from 0 to 1",
                        "{\"askBelowByKind\": [0.5]}", "askBelowByKind must be an object",
                        "{\"askBelowByKind\": {\"write\": 0.01}}",
                                "denyBelow (0.02) must not be above askBelowByKind.write (0.01)")
                .entrySet()) {
            String json = "{\"reviewer\": {\"enabled\": true, \"model\": \"local\", "
                    + bad.getKey().substring(1) + "}";
            var e = assertThrows(ConfigException.class, () -> Settings.parse(json, "t"), json);
            assertTrue(e.getMessage().contains(bad.getValue()), e.getMessage());
        }
    }
}
