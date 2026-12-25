package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.ConfigException;
import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.DenyList;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 220: a skill, command, function or agent that the deny list names doesn't load; the user sees why, the agent nothing. */
class DeniedDefinitionsTest {

    @TempDir
    Path tmp;

    private Path home;
    private Path ws;
    private final List<String> asked = new ArrayList<>();

    private static void write(Path f, String text) throws Exception {
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    /** One of each kind in {@code root}, called {@code name}. */
    private static void define(Path root, String name, String what) throws Exception {
        write(root.resolve("skills/" + name + "/SKILL.md"), "---\ndescription: " + what + "\n---\n" + what + "\n");
        write(root.resolve("commands/" + name + ".md"), what + "\n");
        write(root.resolve("functions/" + name + ".js"), "// " + what + "\nfunction " + name + "() { return 1; }\n");
        write(root.resolve("agents/" + name + "/agent.json"), "{\"description\": \"" + what + "\"}");
    }

    private interface Body {
        void run(Session s, ReplayProvider replay) throws Exception;
    }

    private void session(String deny, String code, Body body) throws Exception {
        write(Settings.userFile(home), "{\"files\": {\"deny\": " + deny + "}}");
        ReplayProvider[] replay = new ReplayProvider[1];
        try (Session s = Session.open(
                home,
                ws,
                Settings.layered(home, ws, true, null).settings(),
                Session.Access.prompter(op -> {
                            asked.add(op.summary() + op.detail());
                            return Prompter.Answer.ONCE;
                        })
                        .trusted(true),
                (bus, turns) -> replay[0] =
                        ReplayProvider.ofReplies(List.of("```js\n" + code + "\n```", "done"), bus, turns))) {
            s.loop().turn("go", d -> {});
            body.run(s, replay[0]);
        }
    }

    private void folders() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
    }

    @Test
    void theyDontLoadAndOnlyTheUserSeesWhy() throws Exception {
        folders();
        define(home.resolve(".jharness"), "hidmine", "TEXT-HIDDEN");
        define(ws.resolve(".jharness"), "theirs", "TEXT-HIDDEN");
        define(ws.resolve(".jharness"), "fine", "shown");
        String code = """
                const o = [];
                const t = (f) => { try { o.push('ok ' + f()); } catch (e) { o.push('err ' + e.message); } };
                t(() => api.skills()); t(() => api.commands()); t(() => api.functions()); t(() => api.customAgents());
                t(() => api.skill('nothere')); t(() => api.spawnAgent({task: 'x', agent: 'nothere'}));
                o.join('\\n')""";
        session(
                "[\"hidmine\", \"hidmine.*\", \"theirs/SKILL.md\", \"theirs/agent.json\", \"theirs.md\", \"theirs.js\"]",
                code,
                (s, replay) -> {
                    String model = replay.requests().toString();
                    assertFalse(model.contains("TEXT-HIDDEN"), model);
                    assertFalse(model.contains("hidmine"), model);
                    assertFalse(model.contains("theirs"), model);
                    assertTrue(model.contains("fine"), model);
                    assertFalse(Files.readString(s.logPath()).contains("theirs"), "nor do the events");
                    for (String kind : List.of("skills", "commands", "functions", "agents")) {
                        String errors = s.extensions(kind).errors().toString();
                        assertTrue(errors.contains("hidmine") && errors.contains("theirs"), kind + ": " + errors);
                        assertTrue(errors.contains("is on the deny list (files.deny), so it doesn't load"), errors);
                        assertFalse(s.extensionNames(kind).contains("theirs"), kind);
                        assertTrue(s.extensionNames(kind).contains("fine"), kind);
                        assertNull(s.extension(kind, "theirs"), kind);
                    }
                    assertFalse(s.customAgents().containsKey("theirs"));
                });
    }

    @Test
    void aListThatNamesTheWholeFolderTurnsNothingOff() throws Exception {
        folders();
        define(ws.resolve(".jharness"), "fine", "shown");
        session("[\".jharness\", \".jharness/**\", \".jharness/skills/fine\"]", "1", (s, replay) -> {
            for (String kind : List.of("skills", "commands", "functions", "agents")) {
                assertTrue(s.extensionNames(kind).contains("fine"), kind);
            }
        });
    }

    @Test
    void savingOrDeletingOneIsRefusedWithoutItsText() throws Exception {
        folders();
        define(ws.resolve(".jharness"), "theirs", "TEXT-HIDDEN");
        String code = """
                const o = [];
                const t = (f) => { try { o.push('ok ' + f()); } catch (e) { o.push('err ' + e.message); } };
                for (const name of ['theirs', 'nowhere']) {
                  t(() => api.saveSkill({name, description: 'd', body: 'b'}));
                  t(() => api.saveCommand({name, text: 'x'})); t(() => api.saveCommand({name, kind: 'js', text: 'function run() {}'})); t(() => api.deleteCommand(name));
                  t(() => api.saveFunction({name, description: 'd', code: 'function ' + name + '() {}'})); t(() => api.deleteFunction(name));
                  t(() => api.saveAgent({name, description: 'd'})); t(() => api.deleteAgent(name)); t(() => api.spawnAgent({task: 'x', agent: name}));
                }
                o.join('\\n')""";
        session("[\"theirs\", \"theirs.*\", \"nowhere\", \"nowhere.md\", \"nowhere.js\"]", code, (s, replay) -> {
            String result = replay.requests().getLast().messages().getLast().content();
            List<String> lines = result.lines()
                    .filter(l -> l.contains("err ") || l.contains("ok "))
                    .toList();
            assertEquals(18, lines.size(), result);
            assertTrue(lines.stream().allMatch(l -> l.contains("err ") && l.contains("is on the deny list")), result);
            // The same answer whether there is one or not.
            assertEquals(
                    lines.subList(0, 9).stream()
                            .map(l -> l.substring(l.indexOf("err ")).replace("theirs", "nowhere"))
                            .toList(),
                    lines.subList(9, 18));
            assertEquals(List.of(), asked);
            assertFalse(Files.readString(s.logPath()).contains("TEXT-HIDDEN"));
        });
        assertTrue(Files.readString(ws.resolve(".jharness/commands/theirs.md")).contains("TEXT-HIDDEN"));
    }

    @Test
    void anAgentToRunAsIsRefusedWithTheReason() throws Exception {
        folders();
        define(home.resolve(".jharness"), "hidmine", "x");
        var e = assertThrows(
                ConfigException.class,
                () -> AgentDefinition.resolve(home, ws, true, "hidmine", new DenyList(List.of("hidmine"))));
        assertEquals("agent \"hidmine\" is on the deny list (files.deny), so it doesn't load", e.getMessage());
        assertEquals(
                "hidmine", AgentDefinition.resolve(home, ws, true, "hidmine").name());
    }
}
