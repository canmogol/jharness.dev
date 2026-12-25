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
                    for (String kind : KINDS) {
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

    private static final List<String> KINDS = List.of("skills", "commands", "functions", "agents");

    /** The kinds of which a definition called {@code name} loads. */
    private static List<String> loading(Session s, String name) {
        return KINDS.stream().filter(k -> s.extensionNames(k).contains(name)).toList();
    }

    @Test
    void aListThatNamesTheWholeFolderTurnsNothingOff() throws Exception {
        folders();
        define(ws.resolve(".jharness"), "fine", "shown");
        for (String whole : List.of(
                ".jharness",
                ".jharness/",
                ".jharness/**",
                "**/.jharness/**",
                ".jharness/*",
                ".jharness/*/*",
                ".jharness/skills/**/*",
                ".jharness/skills/*/*",
                "./.jharness/skills/*/*/",
                ".jharness/agents/**/*",
                "/.jharness/functions/*.*",
                ".jharness/**/*.*",
                ".jharness/{skills/*/*,commands/*.*,agents/**/*}",
                ".jharness/skills\", \".jharness/commands/**\", \"functions\", \"**/agents/**",
                ".jharness/{skills,commands,functions,agents}/*")) {
            session("[\"" + whole + "\"]", "1", (s, replay) -> assertEquals(KINDS, loading(s, "fine"), whole));
        }
    }

    /** The agent can't read such a file, so it doesn't get it as a definition either. */
    @Test
    void oneNamedByItsPathInTheWorkspaceDoesntLoad() throws Exception {
        folders();
        define(ws.resolve(".jharness"), "zorro", "TEXT-HIDDEN");
        define(ws.resolve(".jharness"), "fine", "shown");
        for (String list : List.of(
                "\".jharness/skills/zorro/**\", \".jharness/commands/zorro.md\", \".jharness/functions/zorro.js\", \".jharness/agents/zorro\"",
                "\"**/skills/zorro/**\", \"commands/zorro.md/**\", \"**/functions/zorro.*\", \"**/agents/zorro/agent.json\"",
                "\"/.jharness/*/zorro\", \".jharness/*/zorro.*\"",
                "\".jharness/skills/[!f]*\", \".jharness/commands/[!f]*\", \".jharness/functions/[!f]*\", \".jharness/agents/[!f]*\"",
                "\".jharness/{skills/*/*,skills/zorro}\", \".jharness/{commands,functions,agents}/z*\"",
                // Named by itself, it counts next to a glob that names the whole folder.
                "\".jharness/**\", \".jharness/skills/zorro\", \".jharness/{commands,functions}/zorr?.{md,js}\", \".jharness/agents/zorro/\"")) {
            session(
                    "[" + list + "]",
                    "api.skills() + api.commands() + api.functions() + api.customAgents()",
                    (s, replay) -> {
                        assertEquals(List.of(), loading(s, "zorro"), list);
                        assertEquals(KINDS, loading(s, "fine"), list);
                        assertFalse(replay.requests().toString().contains("TEXT-HIDDEN"), list);
                        assertFalse(replay.requests().toString().contains("zorro"), list);
                    });
        }
    }

    /** A glob for the files' kind names every one of them, by the file's own name or by its path. */
    @Test
    void aGlobForTheirFilesCounts() throws Exception {
        folders();
        define(ws.resolve(".jharness"), "fine", "shown");
        for (String glob : List.of("*.md", "**/*.md", ".jharness/commands/*.md")) {
            session(
                    "[\"" + glob + "\"]",
                    "1",
                    (s, replay) -> assertFalse(loading(s, "fine").contains("commands"), glob));
        }
    }

    /** The user's own files have no path in a workspace, so such a glob is about the project's. */
    @Test
    void aPathInTheWorkspaceLeavesTheUsersOwn() throws Exception {
        folders();
        define(home.resolve(".jharness"), "zorro", "the user's");
        session(
                "[\".jharness/skills/zorro\", \".jharness/commands/zorro.md\", \".jharness/functions/zorro.js\", \".jharness/agents/zorro\"]",
                "1",
                (s, replay) -> assertEquals(KINDS, loading(s, "zorro")));
    }

    /** Such a glob is about the workspace's own {@code release}, which file calls refuse; the definitions they still read. */
    @Test
    void aGlobFromTheWorkspacesTopLeavesADefinitionOfThatName() throws Exception {
        folders();
        define(home.resolve(".jharness"), "mine", "shown");
        define(ws.resolve(".jharness"), "release", "shown");
        for (String top : List.of("/NAME", "./NAME", "/NAME/**", "/NAME.*", "./{NAME,NAME.md,NAME.js}")) {
            String globs = top.replace("NAME", "release") + "\", \"" + top.replace("NAME", "mine");
            session("[\"" + globs + "\"]", "1", (s, replay) -> {
                assertEquals(KINDS, loading(s, "release"), top);
                assertEquals(KINDS, loading(s, "mine"), top);
            });
        }
    }

    /** A project's hidden one neither stands in the way of the user's own nor goes unsaid. */
    @Test
    void aHiddenProjectOneLeavesTheUsersOwnUsable() throws Exception {
        folders();
        define(home.resolve(".jharness"), "zorro", "the user's");
        define(ws.resolve(".jharness"), "zorro", "TEXT-HIDDEN");
        String code = """
                const o = [];
                const t = (f) => { try { f(); o.push('ok'); } catch (e) { o.push(e.message); } };
                const name = 'zorro', description = 'saved';
                t(() => api.saveSkill({name, description, body: 'b'}));
                t(() => api.saveCommand({name, text: 'saved'})); t(() => api.deleteCommand(name));
                t(() => api.saveFunction({name, description, code: 'function zorro() { return 2; }'})); t(() => api.deleteFunction(name));
                t(() => api.saveAgent({name, description})); t(() => api.deleteAgent(name));
                o.join('|')""";
        session("[\"**/.jharness/*/zorro\", \".jharness/*/zorro.*\"]", code, (s, replay) -> {
            String result = replay.requests().getLast().messages().getLast().content();
            assertTrue(result.contains("ok|ok|ok|ok|ok|ok|ok"), result);
            assertFalse(asked.toString().contains("TEXT-HIDDEN"), asked.toString());
        });
        assertTrue(Files.readString(home.resolve(".jharness/skills/zorro/SKILL.md"))
                .contains("saved"));
        for (String gone : List.of("commands/zorro.md", "functions/zorro.js", "agents/zorro/agent.json")) {
            assertFalse(Files.exists(home.resolve(".jharness/" + gone)), gone);
            assertTrue(Files.readString(ws.resolve(".jharness/" + gone)).contains("TEXT-HIDDEN"), gone);
        }
    }

    @Test
    void aHiddenProjectAgentIsReportedBesideTheUsersOwn() throws Exception {
        folders();
        define(home.resolve(".jharness"), "zorro", "the user's");
        write(ws.resolve(".jharness/agents/zorro/agent.json"), "{\"description\": \"TEXT-HIDDEN\"}");
        session("[\".jharness/agents/zorro\"]", "api.customAgents()", (s, replay) -> {
            assertEquals(
                    List.of("zorro (project): " + DeniedDefinitions.WHY),
                    s.extensions("agents").errors());
            assertTrue(s.extensionNames("agents").contains("zorro"));
            assertEquals("the user's", s.customAgents().get("zorro"));
            assertFalse(replay.requests().toString().contains("TEXT-HIDDEN"));
        });
    }

    /** Only a file that is there makes a definition a hidden one. */
    @Test
    void aGlobForAFileADefinitionDoesntHaveLeavesIt() throws Exception {
        folders();
        for (Path root : List.of(home, ws)) {
            String name = root.equals(home) ? "mine" : "fine";
            define(root.resolve(".jharness"), name, "shown");
            define(root.resolve(".jharness"), name + "js", "TEXT-HIDDEN");
            write(root.resolve(".jharness/skills/" + name + "js/helpers.js"), "const x = 1;\n");
            write(root.resolve(".jharness/agents/" + name + "js/helpers.js"), "const x = 1;\n");
        }
        for (String glob : List.of("*.js", "prompt.md\", \"helpers.js")) {
            session("[\"" + glob + "\"]", "1", (s, replay) -> {
                for (String name : List.of("mine", "fine")) {
                    List<String> load = loading(s, name);
                    assertTrue(load.containsAll(List.of("skills", "commands", "agents")), glob + ": " + load);
                    List<String> with = loading(s, name + "js");
                    assertFalse(with.contains("skills") || with.contains("agents"), glob + ": " + with);
                }
            });
        }
    }

    /** What a save or a delete would write or remove decides, so a glob for scripts leaves the rest. */
    @Test
    void aGlobForScriptsRefusesOnlyWhatTouchesOne() throws Exception {
        folders();
        define(ws.resolve(".jharness"), "fine", "shown");
        define(ws.resolve(".jharness"), "withjs", "TEXT-HIDDEN");
        write(ws.resolve(".jharness/skills/withjs/helpers.js"), "const x = 1;\n");
        write(ws.resolve(".jharness/agents/withjs/helpers.js"), "const x = 1;\n");
        Files.delete(ws.resolve(".jharness/commands/withjs.md"));
        write(ws.resolve(".jharness/commands/withjs.js"), "// TEXT-HIDDEN\nfunction run() {}\n");
        String code = """
                const o = [];
                const t = (f) => { try { f(); o.push('ok'); } catch (e) { o.push(e.message.includes('deny list') ? 'denied' : e.message); } };
                const d = 'd', name = 'fine', js = 'withjs';
                t(() => api.saveSkill({name, description: d, body: 'b'}));
                t(() => api.saveSkill({name, description: d, body: 'b', helpers: 'const y = 1;'}));
                t(() => api.saveSkill({name: js, description: d, body: 'b'}));
                t(() => api.saveAgent({name, description: d, prompt: 'p'}));
                t(() => api.saveAgent({name, description: d, helpers: 'const y = 1;'}));
                t(() => api.saveAgent({name: js, description: d})); t(() => api.deleteAgent(js)); t(() => api.deleteAgent(name));
                t(() => api.saveCommand({name, text: 'x'})); t(() => api.saveCommand({name: 'other', kind: 'js', text: 'function run() {}'}));
                t(() => api.saveCommand({name: js, text: 'x'})); t(() => api.deleteCommand(js)); t(() => api.deleteCommand(js));
                t(() => api.saveFunction({name, description: d, code: 'function fine() {}'})); t(() => api.deleteFunction(name));
                o.join('|')""";
        session("[\"*.js\"]", code, (s, replay) -> {
            String result = replay.requests().getLast().messages().getLast().content();
            assertTrue(
                    result.contains(
                            "ok|denied|denied|ok|denied|denied|denied|ok|ok|denied|ok|ok|there is no command withjs|denied|denied"),
                    result);
            assertFalse(String.join("", asked).contains("TEXT-HIDDEN"), asked.toString());
        });
        assertTrue(Files.exists(ws.resolve(".jharness/skills/withjs/helpers.js")));
        assertTrue(Files.exists(ws.resolve(".jharness/commands/withjs.js")));
    }

    /** An agent with a hidden file is unknown to the model, and explained to the user. */
    @Test
    void anAgentWithAHiddenFileIsUnknownToTheModel() throws Exception {
        folders();
        define(ws.resolve(".jharness"), "withjs", "x");
        write(ws.resolve(".jharness/agents/withjs/helpers.js"), "const x = 1;\n");
        String code = """
                const t = (name) => { try { return api.spawnAgent({task: 'x', agent: name}); } catch (e) { return e.message.replaceAll(name, 'NAME'); } };
                String(t('withjs') === t('nowhere'))""";
        session("[\"*.js\"]", code, (s, replay) -> {
            String result = replay.requests().getLast().messages().getLast().content();
            assertTrue(result.contains("true"), result);
        });
        var e = assertThrows(
                ConfigException.class,
                () -> AgentDefinition.resolve(home, ws, true, "withjs", new DenyList(List.of("*.js"))));
        assertEquals("agent \"withjs\" is on the deny list (files.deny), so it doesn't load", e.getMessage());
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
