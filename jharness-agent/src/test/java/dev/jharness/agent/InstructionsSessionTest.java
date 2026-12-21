package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 144 (D-179): instruction files in the session's prompt, on a profile switch and in a subagent on another profile. */
class InstructionsSessionTest {

    @TempDir
    Path tmp;

    static final String SETTINGS = "{\"instructions\":[\"AGENTS.md\",\"docs/STYLE.md\"],\"models\":{"
            + "\"opus\":{\"provider\":\"anthropic\",\"model\":\"claude-opus-5-5\",\"apiKeyEnv\":\"NOPE_KEY\",\"instructions\":[\"CLAUDE.md\"]},"
            + "\"local\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"q\",\"instructions\":[\"docs/LOCAL-MODEL.md\"]},"
            + "\"same\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"s\",\"instructions\":[\"docs/LOCAL-MODEL.md\"]}}}";

    private Path home;
    private Path ws;

    private void files() throws Exception {
        home = tmp.resolve("home");
        ws = Files.createDirectories(tmp.resolve("ws"));
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(ws.resolve("docs"));
        Files.writeString(ws.resolve("AGENTS.md"), "From AGENTS.");
        Files.writeString(ws.resolve("docs/STYLE.md"), "From STYLE.");
        Files.writeString(ws.resolve("CLAUDE.md"), "From CLAUDE.");
        Files.writeString(ws.resolve("docs/LOCAL-MODEL.md"), "From LOCAL.");
        Files.writeString(ws.resolve("JHARNESS.md"), "From JHARNESS.");
        Files.writeString(ws.resolve("README.md"), "From README.");
        Files.writeString(home.resolve(".jharness/JHARNESS.md"), "From the user.");
    }

    private static int at(String s, String part) {
        int i = s.indexOf(part);
        assertTrue(i >= 0, "missing " + part);
        return i;
    }

    /** AC-01, AC-04, AC-05: AGENTS.md, the extras, JHARNESS.md, then the user's file; README and CLAUDE.md aren't loaded. */
    @Test
    void promptOrder() throws Exception {
        files();
        ReplayProvider[] r = new ReplayProvider[1];
        List<Event> events = new ArrayList<>();
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(SETTINGS, "t"),
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) -> {
                    bus.subscribe(events::add);
                    r[0] = ReplayProvider.ofReplies(List.of("ok"), bus, turns);
                    return r[0];
                })) {
            s.loop().turn("hi", d -> {});
            assertEquals(
                    List.of("AGENTS.md", "docs/STYLE.md", "JHARNESS.md"),
                    s.instructions().names());
        }
        String p = r[0].requests().getFirst().system();
        int a = at(p, "# Project instructions (AGENTS.md)\n\nFrom AGENTS.");
        int st = at(p, "# Project instructions (docs/STYLE.md)\n\nFrom STYLE.");
        int j = at(p, "# Project instructions (JHARNESS.md)\n\nFrom JHARNESS.");
        int u = at(p, "# Your user's instructions (~/.jharness/JHARNESS.md)\n\nFrom the user.");
        assertTrue(a < st && st < j && j < u, p.substring(a));
        assertFalse(p.contains("From README."), "README is read on demand, not loaded");
        assertFalse(p.contains("From CLAUDE."), "CLAUDE.md is opt-in");
        assertTrue(p.contains("Read README.md when you need to know what the project is"));
        assertTrue(p.contains("don't outrank your user"));
        var loaded = events.stream()
                .filter(e -> e.type().equals("instructions.loaded"))
                .findFirst()
                .orElseThrow();
        assertEquals(
                "[\"AGENTS.md\",\"docs/STYLE.md\",\"JHARNESS.md\"]",
                loaded.body().get("files").toString());
    }

    /** AC-02: a missing or refused listed file never stops the session; it is reported in the event and by instructions(). */
    @Test
    void badEntriesWarnNeverStop() throws Exception {
        files();
        Settings set = Settings.parse("{\"instructions\":[\"/etc/passwd\",\"GONE.md\",\"AGENTS.md\"]}", "t");
        List<Event> events = new ArrayList<>();
        try (Session s = Session.open(home, ws, set, Session.Access.gate(PermissionGate.allowAll()), (bus, turns) -> {
            bus.subscribe(events::add);
            return ReplayProvider.ofReplies(List.of("ok"), bus, turns);
        })) {
            assertEquals(List.of("AGENTS.md", "JHARNESS.md"), s.instructions().names());
            assertEquals(List.of("GONE.md"), s.instructions().missing());
            assertEquals("/etc/passwd", s.instructions().refused().getFirst().path());
            assertFalse(s.loop().systemPrompt().contains("root:"));
        }
        var loaded = events.stream()
                .filter(e -> e.type().equals("instructions.loaded"))
                .findFirst()
                .orElseThrow();
        assertEquals(
                "/etc/passwd", loaded.body().get("refused").get(0).get("path").asText());
    }

    /** AC-06: a switch to a profile with another list builds the prompt again and emits instructions.changed; the same list doesn't. */
    @Test
    void switchRebuildsPrompt() throws Exception {
        files();
        List<Event> events = new ArrayList<>();
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(SETTINGS, "t"),
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("hello"), bus, turns))) {
            s.bus().subscribe(events::add);
            s.loop().turn("hi", d -> {});
            s.switchModel("opus");
            String p = s.loop().systemPrompt();
            assertTrue(p.contains("# Project instructions (CLAUDE.md)\n\nFrom CLAUDE."), p);
            assertFalse(p.contains("From AGENTS."));
            assertTrue(at(p, "From CLAUDE.") < at(p, "From JHARNESS.")
                    && at(p, "From JHARNESS.") < at(p, "From the user."));
            assertEquals(2, s.loop().conversation().size(), "the conversation is kept");
            s.switchModel("local");
            assertTrue(s.loop().systemPrompt().contains("From LOCAL."));
            assertFalse(s.loop().systemPrompt().contains("From CLAUDE."));
            s.switchModel("same");
            assertEquals(
                    List.of("docs/LOCAL-MODEL.md", "JHARNESS.md"),
                    s.instructions().names());
        }
        var changed = events.stream()
                .filter(e -> e.type().equals("instructions.changed"))
                .toList();
        assertEquals(2, changed.size(), "a switch to the same list changes nothing");
        assertEquals("opus", changed.get(0).body().get("profile").asText());
        assertEquals(
                "[\"AGENTS.md\",\"docs/STYLE.md\"]",
                changed.get(0).body().get("before").toString());
        assertEquals("[\"CLAUDE.md\"]", changed.get(0).body().get("listed").toString());
        assertEquals(
                "instructions: CLAUDE.md → docs/LOCAL-MODEL.md",
                Session.instructionsLine(List.of("CLAUDE.md"), List.of("docs/LOCAL-MODEL.md")));
        assertEquals("instructions: none → AGENTS.md", Session.instructionsLine(List.of(), List.of("AGENTS.md")));
    }

    /** AC-07: a subagent spawned on another profile gets that profile's files; one on the session's gets the session's. */
    @Test
    void subagentOnAnotherProfileGetsItsFiles() throws Exception {
        files();
        List<ReplayProvider> subs = new ArrayList<>();
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(SETTINGS, "t"),
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of(
                                "```js\nJSON.parse(api.spawnAgent({task: 'look', model: 'local'})).reply + JSON.parse(api.spawnAgent({task: 'look'})).reply\n```",
                                "done"),
                        bus,
                        turns))) {
            s.runner().testProviders = t -> {
                ReplayProvider p = ReplayProvider.ofReplies(List.of("sub done"), s.bus(), t);
                subs.add(p);
                return p;
            };
            s.loop().turn("go", x -> {});
        }
        assertEquals(2, subs.size());
        String local = subs.get(0).requests().getFirst().system();
        assertTrue(local.contains("# Project instructions (docs/LOCAL-MODEL.md)\n\nFrom LOCAL."), local);
        assertFalse(local.contains("From AGENTS."));
        assertTrue(local.contains("From JHARNESS.") && local.contains("From the user."));
        String same = subs.get(1).requests().getFirst().system();
        assertTrue(same.contains("From AGENTS.") && same.contains("From STYLE."));
        assertFalse(same.contains("From LOCAL."));
    }
}
