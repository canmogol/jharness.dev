package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 144 (D-179): the {@code instructions} lists, top level and per profile. */
class InstructionsSettingsTest {

    @TempDir
    Path tmp;

    static final String PROFILES = "\"model\":\"opus\",\"models\":{"
            + "\"opus\":{\"provider\":\"anthropic\",\"model\":\"claude-opus-5-5\",\"instructions\":[\"CLAUDE.md\"]},"
            + "\"local\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"q\",\"instructions\":[\"docs/LOCAL-MODEL.md\"]},"
            + "\"plain\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"p\"}}";

    /** AC-01: without the setting, every profile reads AGENTS.md. */
    @Test
    void defaultIsAgentsMd() throws Exception {
        assertEquals(List.of("AGENTS.md"), Settings.defaults().models().instructions(null));
        Settings s = Settings.parse("{" + PROFILES.replace(",\"instructions\":[\"CLAUDE.md\"]", "") + "}", "t");
        assertEquals(List.of("AGENTS.md"), s.models().instructions("opus"));
        assertEquals(List.of("AGENTS.md"), s.models().instructions("plain"));
        assertEquals(List.of("docs/LOCAL-MODEL.md"), s.models().instructions("local"));
    }

    /** AC-02: a profile's list replaces the top-level one; profiles without one, a null profile and unknown names get the top level. */
    @Test
    void profileListReplacesTopLevel() throws Exception {
        Settings s = Settings.parse(
                "{\"instructions\":[\"AGENTS.md\",\"docs/STYLE.md\",\"AGENTS.md\"]," + PROFILES + "}", "t");
        assertEquals(List.of("CLAUDE.md"), s.models().instructions("opus"));
        assertEquals(List.of("docs/LOCAL-MODEL.md"), s.models().instructions("local"));
        assertEquals(List.of("AGENTS.md", "docs/STYLE.md"), s.models().instructions("plain"), "duplicates dropped");
        assertEquals(List.of("AGENTS.md", "docs/STYLE.md"), s.models().instructions(null));
        assertEquals(List.of("AGENTS.md", "docs/STYLE.md"), s.models().instructions("nope"));
        assertEquals(
                List.of(),
                Settings.parse("{\"instructions\":[]}", "t").models().instructions(null),
                "an empty list reads only JHARNESS.md");
    }

    /** AC-02: the list's shape is checked with the other settings; paths themselves are checked when the files are read. */
    @Test
    void badShapesAreRefused() {
        for (String bad : List.of("\"AGENTS.md\"", "[1]", "[\"\"]", "[\"a\\nb\"]", "{}")) {
            ConfigException e = assertThrows(
                    ConfigException.class, () -> Settings.parse("{\"instructions\":" + bad + "}", "t"), bad);
            assertTrue(e.getMessage().contains("instructions"), e.getMessage());
        }
        StringBuilder many = new StringBuilder("[");
        for (int i = 0; i < 17; i++) {
            many.append(i == 0 ? "" : ",").append("\"f").append(i).append(".md\"");
        }
        assertThrows(ConfigException.class, () -> Settings.parse("{\"instructions\":" + many + "]}", "t"));
        ConfigException p = assertThrows(
                ConfigException.class,
                () -> Settings.parse(
                        "{\"models\":{\"a\":{\"provider\":\"anthropic\",\"model\":\"m\","
                                + "\"instructions\":\"CLAUDE.md\"}}}",
                        "t"));
        assertTrue(p.getMessage().contains("models.a.instructions"), p.getMessage());
    }

    /** AC-03: a project sets the lists only when trusted; the user's settings always. */
    @Test
    void projectListsOnlyWhenTrusted() throws Exception {
        Path home = tmp.resolve("home");
        Path ws = tmp.resolve("ws");
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(ws.resolve(".jharness"));
        Files.writeString(
                home.resolve(".jharness/settings.json"),
                "{\"instructions\":[\"AGENTS.md\",\"MINE.md\"]," + PROFILES + "}");
        Files.writeString(
                ws.resolve(".jharness/settings.json"),
                "{\"instructions\":[\"PROJECT.md\"]," + "\"models\":{\"opus\":{\"instructions\":[\"docs/OPUS.md\"]}}}");
        Settings.Layered trusted = Settings.layered(home, ws, true, null);
        assertEquals(List.of("PROJECT.md"), trusted.settings().models().instructions("plain"));
        assertEquals(List.of("docs/OPUS.md"), trusted.settings().models().instructions("opus"));
        assertEquals(
                "claude-opus-5-5",
                trusted.settings().models().resolve("opus").model(),
                "the rest of the user's profile is kept");
        Settings.Layered untrusted = Settings.layered(home, ws, false, null);
        assertEquals(
                List.of("AGENTS.md", "MINE.md"), untrusted.settings().models().instructions("plain"));
        assertEquals(List.of("CLAUDE.md"), untrusted.settings().models().instructions("opus"));
        assertTrue(
                untrusted.ignored().contains("instructions"),
                untrusted.ignored().toString());
    }

    /** Spec 165 AC-07: {@code folderInstructions} is on by default, a boolean; an untrusted project may only turn it off. */
    @Test
    void folderInstructions() throws Exception {
        assertTrue(Settings.defaults().folderInstructions());
        assertFalse(Settings.parse("{\"folderInstructions\": false}", "t").folderInstructions());
        var bad = assertThrows(ConfigException.class, () -> Settings.parse("{\"folderInstructions\": \"no\"}", "t"));
        assertTrue(bad.getMessage().contains("\"folderInstructions\" must be true or false"), bad.getMessage());
        Path home = tmp.resolve("home165");
        Path ws = tmp.resolve("ws165");
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(ws.resolve(".jharness"));
        Files.writeString(ws.resolve(".jharness/settings.json"), "{\"folderInstructions\": false}");
        assertFalse(
                Settings.layered(home, ws, false, null).settings().folderInstructions(),
                "turning it off only tightens");
        assertFalse(Settings.layered(home, ws, true, null).settings().folderInstructions());
        Files.writeString(home.resolve(".jharness/settings.json"), "{\"folderInstructions\": false}");
        Files.writeString(ws.resolve(".jharness/settings.json"), "{\"folderInstructions\": true}");
        Settings.Layered untrusted = Settings.layered(home, ws, false, null);
        assertFalse(untrusted.settings().folderInstructions(), "an untrusted project can't turn it on");
        assertTrue(
                untrusted.ignored().contains("folderInstructions"),
                untrusted.ignored().toString());
        assertTrue(Settings.layered(home, ws, true, null).settings().folderInstructions());
    }
}
