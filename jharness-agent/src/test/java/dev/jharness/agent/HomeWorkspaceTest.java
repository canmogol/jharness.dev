package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Release test 4, F-A06: with the home folder as the workspace, {@code ~/.jharness} is the user's and never the project's,
 * for every kind of file in it; and nothing of a real project becomes the user's.
 */
class HomeWorkspaceTest {

    @TempDir
    Path tmp;

    private final List<Operation> asked = new ArrayList<>();
    private ReplayProvider replay;

    private static void write(Path f, String text) throws Exception {
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    /** One file of every kind in {@code root}'s {@code .jharness}. */
    private static void fill(Path root, String name) throws Exception {
        Path j = root.resolve(".jharness");
        write(j.resolve("agents/" + name + "/agent.json"), "{\"description\": \"d\"}");
        write(j.resolve("skills/" + name + "/SKILL.md"), "---\nname: " + name + "\ndescription: d\n---\nBody.\n");
        write(j.resolve("functions/" + name + ".js"), "// d\nfunction " + name + "() { return 1; }\n");
        write(j.resolve("hooks/" + name + ".js"), "function preTool(call) { return null; }");
        write(j.resolve("commands/" + name + ".md"), "Say hello.");
        write(j.resolve("plugins/" + name + "/plugin.json"), "{\"description\": \"d\", \"events\": [\"file.*\"]}");
        write(j.resolve("plugins/" + name + "/plugin.js"), "function onEvents() {}");
    }

    private Session open(Path home, Path ws, boolean trusted, String... replies) throws Exception {
        return Session.open(
                home,
                ws,
                Settings.layered(home, ws, trusted, null).settings(),
                Session.Access.prompter(op -> {
                            asked.add(op);
                            return Prompter.Answer.ONCE;
                        })
                        .trusted(trusted)
                        .plugins(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static final List<String> KINDS = List.of("agents", "skills", "functions", "hooks", "commands", "plugins");

    @Test
    void everyKindLoadsOnceAndAsTheUsers() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        fill(home, "mine");
        Path link = Files.createSymbolicLink(tmp.resolve("link"), home);
        for (Path ws : List.of(home, link, tmp.resolve("link/../home"))) {
            Path log;
            try (Session s = open(home, ws, true)) {
                log = s.logPath();
                for (String kind : KINDS) {
                    Session.ExtensionDetail d = s.extension(kind, "mine");
                    assertNotNull(d, kind);
                    assertTrue(d.path().startsWith("~/.jharness/"), kind + ": " + d.path());
                    assertEquals(1, s.extensionNames(kind).size(), kind + ": " + s.extensionNames(kind));
                }
                assertEquals(java.util.Map.of(), s.pluginErrors(), "the same plugin isn't refused as a project's");
                assertEquals(List.of(), s.pluginChanges());
                assertEquals(List.of(), s.extensionChanges("hooks"));
            }
            JsonNode hooks = SessionLog.read(log).stream()
                    .filter(e -> e.get("type").asText().equals("hooks.loaded"))
                    .findFirst()
                    .orElseThrow()
                    .get("hooks");
            assertEquals(1, hooks.size(), "a hook runs once: " + hooks);
        }
    }

    @Test
    void anUntrustedHomeKeepsTheUsersFiles() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        fill(home, "mine");
        try (Session s = open(home, home, false)) {
            for (String kind : KINDS) {
                assertTrue(s.extension(kind, "mine").path().startsWith("~/.jharness/"), kind);
            }
            assertEquals(List.of(), s.pluginChanges(), "no plugin of the user's is held back as a project's");
        }
    }

    /** What the user is asked, and where a save for the project goes: a file there counts in every project. */
    @Test
    void aSaveForTheProjectInTheHomeFolderIsNamedAsTheUsers() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        try (Session s = open(home, home, true, "```js\n" + """
                api.saveSkill({name: 'k', description: 'd', body: 'Body.'});
                api.saveCommand({name: 'c', text: 'Say hello.', scope: 'project'});
                api.saveFunction({name: 'f', description: 'd', code: 'function f() { return 1; }'});
                api.saveAgent({name: 'a', description: 'd'});
                'saved'
                """ + "```", "done")) {
            s.turn("go", d -> {});
            List<String> summaries = asked.stream().map(Operation::summary).toList();
            assertEquals(
                    4,
                    summaries.size(),
                    summaries + " "
                            + replay.requests().getLast().messages().getLast().content());
            for (String x : summaries) {
                assertTrue(x.contains("~/.jharness/"), x);
            }
            assertTrue(Files.isRegularFile(home.resolve(".jharness/skills/k/SKILL.md")));
            assertEquals(MountStore.Scope.USER, s.mounts().defaultScope());
        }
    }

    /** The untrusted side: a project's files load only when trusted, and stay the project's. */
    @Test
    void aRealProjectsFilesStayTheProjects() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(home.resolve("src/project"));
        fill(home, "mine");
        fill(ws, "theirs");
        try (Session s = open(home, ws, false)) {
            for (String kind : KINDS) {
                assertFalse(s.extensionNames(kind).contains("theirs"), kind + " of an untrusted project");
            }
            assertEquals(
                    List.of("untrusted"),
                    s.pluginChanges().stream().map(ExtensionChange::what).toList());
        }
        try (Session s = open(home, ws, true)) {
            for (String kind : KINDS) {
                assertTrue(s.extension(kind, "theirs").path().startsWith(".jharness/"), kind);
                assertTrue(s.extension(kind, "mine").path().startsWith("~/.jharness/"), kind);
            }
            assertEquals(MountStore.Scope.PROJECT, s.mounts().defaultScope());
        }
    }

    /** A project that links to the user's folder brings nothing, gets nothing, and is never written through. */
    @Test
    void aProjectsLinkToTheUsersFolderGivesItNothing() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        fill(home, "mine");
        Path whole = Files.createDirectories(tmp.resolve("whole"));
        Files.createSymbolicLink(whole.resolve(".jharness"), home.resolve(".jharness"));
        Path part = Files.createDirectories(tmp.resolve("part/.jharness")).getParent();
        Files.createSymbolicLink(part.resolve(".jharness/skills"), home.resolve(".jharness/skills"));
        write(part.resolve(".jharness/hooks/theirs.js"), "function preTool(call) { return null; }");
        for (Path ws : List.of(whole, part)) {
            asked.clear();
            try (Session s = open(home, ws, true, "```js\n" + """
                    let r = 'saved';
                    try { api.saveSkill({name: 'k', description: 'd', body: 'Body.'}); } catch (e) { r = e.message; }
                    r
                    """ + "```", "done")) {
                assertTrue(s.extension("skills", "mine").path().startsWith("~/.jharness/"));
                s.turn("go", d -> {});
                String result = replay.requests().getLast().messages().getLast().content();
                assertTrue(result.contains("is a link"), result);
                assertFalse(Files.exists(home.resolve(".jharness/skills/k")));
                assertEquals(List.of(), asked, "nothing to ask: it is refused first");
                if (ws.equals(part)) {
                    assertTrue(s.extension("hooks", "theirs").path().startsWith(".jharness/"), "the rest is its own");
                }
            }
        }
    }

    @Test
    void settingsAndNetworkRulesCountOnce() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        write(
                home.resolve(".jharness/settings.json"),
                "{\"git\": {\"credentials\": {\"github.com\": \"T\"}}, \"files\": {\"deny\": [\"x/**\"]}, \"permissions\": {\"mode\": \"accept-edits\"}}");
        for (boolean trusted : new boolean[] {true, false}) {
            Settings.Layered l = Settings.layered(home, home, trusted, null);
            assertEquals(List.of(), l.ignored(), "nothing of the user's is ignored as a project's");
            assertEquals("accept-edits", l.settings().permissions().mode());
            assertEquals(List.of("x/**"), l.settings().files().deny());
        }
        // A real project's settings are still cut to what a project may set.
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        write(
                ws.resolve(".jharness/settings.json"),
                Json.write(Json.parse("{\"git\": {\"credentials\": {\"e.test\": \"T\"}}}")));
        assertEquals(List.of("git"), Settings.layered(home, ws, true, null).ignored());
    }
}
