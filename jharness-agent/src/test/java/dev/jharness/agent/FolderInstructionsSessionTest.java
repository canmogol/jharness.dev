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

/** Spec 165 (D-201): folder instruction files in a session: with the step's result, once, per subagent, after clear and compaction. */
class FolderInstructionsSessionTest {

    @TempDir
    Path tmp;

    private Path home;
    private Path ws;
    private ReplayProvider replay;
    private final List<Event> events = new ArrayList<>();

    private Session open(Settings settings, boolean trusted, String... replies) throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Files.createDirectories(ws.resolve("web/src"));
        Files.createDirectories(ws.resolve("api"));
        Files.writeString(ws.resolve("AGENTS.md"), "Root agents.");
        Files.writeString(ws.resolve("web/AGENTS.md"), "Web agents.");
        Files.writeString(ws.resolve("web/src/JHARNESS.md"), "Src jharness.");
        Files.writeString(ws.resolve("web/src/a.ts"), "a");
        Files.writeString(ws.resolve("web/b.ts"), "b");
        Files.writeString(ws.resolve("api/AGENTS.md"), "Api agents.");
        return Session.open(
                home,
                ws,
                settings,
                Session.Access.gate(PermissionGate.allowAll()).trusted(trusted),
                (bus, turns) -> {
                    bus.subscribe(events::add);
                    replay = ReplayProvider.ofReplies(List.of(replies), bus, turns);
                    return replay;
                });
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private String lastMessage(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    private List<Event> loaded() {
        return events.stream()
                .filter(e -> e.type().equals("instructions.loaded") && e.body().has("folder"))
                .toList();
    }

    /** AC-01, AC-03, AC-05: a read in web/src brings web/ and web/src/ files with that result, once; the system prompt is unchanged. */
    @Test
    void withTheStepsResultOnce() throws Exception {
        try (Session s = open(
                Settings.defaults(),
                true,
                js("api.readFile('web/src/a.ts')"),
                js("api.readFile('web/b.ts')"),
                js("api.listFiles({path: 'api'})"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertEquals(
                    List.of("web/AGENTS.md", "web/src/JHARNESS.md"),
                    s.folderInstructions().loaded("main").subList(0, 2).stream()
                            .map(FolderInstructions.Loaded::path)
                            .toList());
        }
        String first = lastMessage(1);
        assertTrue(
                first.startsWith(AgentLoop.RESULT_PREFIX)
                        && first.indexOf("Result: a") < first.indexOf("# Instructions for"),
                first);
        assertTrue(first.contains("# Instructions for web/ (web/AGENTS.md)") && first.contains("Web agents."), first);
        assertTrue(
                first.contains("# Instructions for web/src/ (web/src/JHARNESS.md)") && first.contains("Src jharness."),
                first);
        assertFalse(first.contains("Root agents."), "root files are in the system prompt");
        assertFalse(lastMessage(2).contains("# Instructions for"), "web/ again adds nothing: " + lastMessage(2));
        assertTrue(
                lastMessage(3).contains("# Instructions for api/ (api/AGENTS.md)"),
                "a listed folder: " + lastMessage(3));
        String system = replay.requests().getFirst().system();
        for (var r : replay.requests()) {
            assertEquals(system, r.system(), "the system prompt is never rebuilt");
        }
        assertFalse(system.contains("Web agents."));
        var ev = loaded();
        assertEquals(
                List.of("web/", "web/src/", "api/"),
                ev.stream().map(e -> e.body().get("folder").asText()).toList());
        assertEquals("main", ev.getFirst().agent());
        assertEquals(11, ev.getFirst().body().get("sizes").get(0).get("chars").asInt());
    }

    /** AC-03: a subagent gets the files of the folders it touches, even those main has. */
    @Test
    void subagentsHaveTheirOwn() throws Exception {
        try (Session s = open(
                Settings.defaults(),
                true,
                js("api.readFile('web/b.ts')"),
                js("api.spawnAgent({task: 'read web/src/a.ts'})"),
                js("api.readFile('web/src/a.ts')"),
                "sub done",
                "done")) {
            s.loop().turn("go", d -> {});
            assertEquals(
                    List.of("web/AGENTS.md", "web/src/JHARNESS.md"),
                    s.folderInstructions().loaded("sub-1").stream()
                            .map(FolderInstructions.Loaded::path)
                            .toList());
            assertEquals(
                    List.of("web/AGENTS.md"),
                    s.folderInstructions().loaded("main").stream()
                            .map(FolderInstructions.Loaded::path)
                            .toList());
        }
        String sub = lastMessage(3);
        assertTrue(
                sub.contains("# Instructions for web/ (web/AGENTS.md)") && sub.contains("# Instructions for web/src/"),
                sub);
        assertFalse(
                lastMessage(4).contains("# Instructions for"),
                "the subagent's touches don't load files for main: " + lastMessage(4));
        assertEquals(
                List.of("main", "sub-1", "sub-1"),
                loaded().stream().map(Event::agent).toList());
    }

    /** AC-04: /clear and /compact forget them, so the next touch brings them again. */
    @Test
    void clearAndCompactForget() throws Exception {
        try (Session s = open(
                Settings.defaults(),
                true,
                js("api.readFile('web/b.ts')"),
                "one",
                js("api.readFile('web/b.ts')"),
                "two",
                "A summary.",
                js("api.readFile('web/b.ts')"),
                "three")) {
            s.loop().turn("go", d -> {});
            s.clear();
            assertTrue(s.folderInstructions().loaded("main").isEmpty());
            s.loop().turn("again", d -> {});
            assertTrue(s.loop().compact().startsWith("Compacted"));
            s.loop().turn("after", d -> {});
        }
        assertTrue(lastMessage(1).contains("# Instructions for web/"), lastMessage(1));
        assertTrue(lastMessage(3).contains("# Instructions for web/"), "after /clear: " + lastMessage(3));
        assertTrue(lastMessage(6).contains("# Instructions for web/"), "after /compact: " + lastMessage(6));
        assertEquals(3, loaded().size());
    }

    /** AC-02, AC-07: read in untrusted projects; "folderInstructions": false turns it off, from the user or an untrusted project. */
    @Test
    void untrustedAndOff() throws Exception {
        try (Session s = open(Settings.defaults(), false, js("api.readFile('web/b.ts')"), "done")) {
            s.loop().turn("go", d -> {});
        }
        assertTrue(lastMessage(1).contains("Web agents."), "untrusted projects read them too");
        events.clear();
        try (Session s = open(
                Settings.parse("{\"folderInstructions\": false}", "t"), true, js("api.readFile('web/b.ts')"), "done")) {
            s.loop().turn("go", d -> {});
            assertFalse(s.folderInstructions().enabled());
        }
        assertFalse(lastMessage(1).contains("# Instructions for"), lastMessage(1));
        assertTrue(loaded().isEmpty());
    }

    /** AC-01: a call's api.call carries the folder it works in, real and relative; none for the root. */
    @Test
    void apiCallCarriesTheFolder() throws Exception {
        try (Session s = open(
                Settings.defaults(),
                true,
                js("api.stat('web/src'); api.grep({pattern: 'a', path: 'web/src/a.ts'}); api.readFile('AGENTS.md')"),
                "done")) {
            s.loop().turn("go", d -> {});
        }
        var calls = events.stream().filter(e -> e.type().equals("api.call")).toList();
        var stat = calls.stream()
                .filter(e -> e.body().get("api").asText().equals("stat"))
                .findFirst()
                .orElseThrow();
        assertEquals("[\"web/src\"]", stat.body().get("folders").toString());
        var grep = calls.stream()
                .filter(e -> e.body().get("api").asText().equals("grep"))
                .findFirst()
                .orElseThrow();
        assertEquals("[\"web/src\"]", grep.body().get("folders").toString(), "grep in a file works in its folder");
        var read = calls.stream()
                .filter(e -> e.body().get("api").asText().equals("readFile"))
                .findFirst()
                .orElseThrow();
        assertFalse(read.body().has("folders"), "the root is never marked");
    }
}
