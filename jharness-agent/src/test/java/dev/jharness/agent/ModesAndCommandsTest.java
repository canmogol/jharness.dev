package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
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

/** Spec 069: switching modes, the note to the model, api.mode, subagent modes, and commands the model writes. */
class ModesAndCommandsTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    ReplayProvider replay;
    final List<Operation> asked = new ArrayList<>();
    Prompter.Answer answer = Prompter.Answer.ONCE;

    private Session open(String settings, boolean trusted, AgentDefinition agent, String... replies) throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        return Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> {
                            asked.add(op);
                            return answer;
                        })
                        .trusted(trusted)
                        .agent(agent),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private String resultOf(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    private String firstUserMessage(int request) {
        return replay.requests().get(request).messages().stream()
                .filter(m -> m.role().equals("user"))
                .reduce((a, b) -> b)
                .orElseThrow()
                .content();
    }

    /** AC-02, AC-04: /mode switches at once, publishes permission.mode, and the next message carries one note. */
    @Test
    void switchingTheModeTellsTheModelOnce() throws Exception {
        Path log;
        try (Session s = open("{}", true, null, js("JSON.parse(api.mode()).mode"), "first", "second", "third")) {
            log = s.logPath();
            assertEquals("ask", s.permissionMode());
            assertTrue(s.mode("accept-edits", "user"));
            assertFalse(s.mode("accept-edits", "user"), "already that mode");
            assertEquals("accept-edits", s.permissionMode());
            s.loop().turn("go", d -> {});
            assertTrue(
                    firstUserMessage(0).contains("switched the permission mode to accept-edits"), firstUserMessage(0));
            assertTrue(resultOf(1).contains("accept-edits"), "api.mode: " + resultOf(1));
            s.loop().turn("again", d -> {});
            assertFalse(firstUserMessage(2).contains("permission mode"), "once: " + firstUserMessage(2));
            s.mode("plan", "user");
            s.mode("auto", "user");
            s.loop().turn("now", d -> {});
            assertTrue(firstUserMessage(3).contains("switched the permission mode to auto"), firstUserMessage(3));
        }
        var modes = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("permission.mode"))
                .toList();
        assertEquals(3, modes.size());
        assertEquals("ask", modes.getFirst().get("before").asText());
        assertEquals("user", modes.getFirst().get("by").asText());
        assertEquals(
                2,
                SessionLog.read(log).stream()
                        .filter(e -> e.get("type").asText().equals("plan.mode"))
                        .count(),
                "plan on, plan off");
    }

    /** AC-02: a custom agent's mode can't change; it only makes the session stricter. */
    @Test
    void aCustomAgentsModeIsLocked() throws Exception {
        Path a = Files.createDirectories(tmp.resolve("home/.jharness/agents/careful"));
        Files.writeString(a.resolve("agent.json"), "{\"description\":\"asks\",\"mode\":\"ask\"}");
        AgentDefinition careful = AgentDefinition.resolve(
                tmp.resolve("home"), Files.createDirectories(tmp.resolve("ws")), false, "careful");
        try (Session s = open("{\"permissions\":{\"mode\":\"auto\"}}", true, careful)) {
            assertEquals("ask", s.permissionMode(), "the stricter of auto and the agent's ask");
            assertTrue(assertThrows(IllegalStateException.class, () -> s.mode("auto", "user"))
                    .getMessage()
                    .contains("can't change"));
        }
        Files.writeString(a.resolve("agent.json"), "{\"description\":\"x\",\"mode\":\"bypass\"}");
        assertThrows(
                dev.jharness.config.ConfigException.class,
                () -> AgentDefinition.resolve(tmp.resolve("home"), tmp.resolve("ws"), false, "careful"));
        Files.writeString(a.resolve("agent.json"), "{\"description\":\"x\",\"mode\":\"ask\",\"plan\":true}");
        assertThrows(
                dev.jharness.config.ConfigException.class,
                () -> AgentDefinition.resolve(tmp.resolve("home"), tmp.resolve("ws"), false, "careful"));
    }

    /** AC-05: a plan subagent can't change files and never asks; a looser mode is no error; api.agents shows the mode. */
    @Test
    void aSubagentsModeIsStricterOnly() throws Exception {
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"accept-edits\"}}",
                true,
                null,
                js(
                        "const r = JSON.parse(api.spawnAgent({task: 'look', mode: 'plan'}));\n"
                                + "const l = JSON.parse(api.spawnAgent({task: 'loose', mode: 'auto'}));\n"
                                + "let bad; try { api.spawnAgent({task: 'x', mode: 'bypass'}) } catch (e) { bad = e.message }\n"
                                + "JSON.stringify({r: r.reply, l: l.reply, modes: JSON.parse(api.agents()).map(a => a.mode), bad})"),
                js(
                        "let m = JSON.parse(api.mode()).mode; try { api.writeFile('p.txt', 'x'); m + ' wrote' } catch (e) { m + ' ' + e.message }"),
                "plan done",
                js(
                        "let m = JSON.parse(api.mode()).mode; try { api.writeFile('l.txt', 'x'); m + ' wrote' } catch (e) { m + ' ' + e.message }"),
                "loose done",
                "all done")) {
            s.loop().turn("go", d -> {});
            String r = resultOf(5);
            assertTrue(r.contains("\"modes\":[\"plan\",\"accept-edits\"]"), r);
            assertTrue(
                    r.contains("\"mode\\\" is plan, ask, accept-edits or auto")
                            || r.contains("is plan, ask, accept-edits or auto"),
                    r);
            assertTrue(resultOf(2).contains("plan") && resultOf(2).contains("runs in plan mode"), resultOf(2));
            assertTrue(
                    resultOf(4).contains("accept-edits wrote"),
                    "auto asked, the session's accept-edits applies: " + resultOf(4));
            assertFalse(Files.exists(ws.resolve("p.txt")));
            assertTrue(Files.exists(ws.resolve("l.txt")));
            assertTrue(asked.isEmpty(), "nothing asked: " + asked);
        }
    }

    /** AC-06: the model lists, saves and deletes commands; each change asks with the whole text and no mode skips it. */
    @Test
    void theModelWritesCommands() throws Exception {
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"auto\"}}",
                true,
                null,
                js(
                        "api.saveCommand({name: 'review', text: '---\\ndescription: review it\\n---\\nReview $ARGUMENTS.'})"),
                js(
                        "const l = JSON.parse(api.commands());\nJSON.stringify(l.commands.map(c => c.command + ':' + c.source)) + ' errors ' + l.errors.length"),
                js(
                        "api.saveCommand({name: 'c-hi', text: 'function run(a) { return {print: \"hi \" + a}; }', kind: 'js', scope: 'user'})"),
                js(
                        "const out = [];\nfor (const q of [{name: 'Bad', text: 'x'}, {name: 'x', text: ''}, {name: 'x', text: 'x', kind: 'py'},"
                                + " {name: 'x', text: 'x', scope: 'team'}, {name: 'broken', text: 'function run( {', kind: 'js'}, {name: 'x', text: 'y', extra: 1}]) {\n"
                                + "  try { api.saveCommand(q); out.push('saved'); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                js("api.deleteCommand('review')"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(
                    resultOf(1).contains("\"change\":\"saved\"") && resultOf(1).contains("/c-review"), resultOf(1));
            assertEquals(Operation.Kind.CONFIG, asked.getFirst().kind(), "auto mode still asked");
            assertTrue(
                    asked.getFirst().detail().path("text").asText().contains("Review $ARGUMENTS."),
                    "the question shows the text");
            assertEquals(
                    ".jharness/commands/review.md",
                    asked.getFirst().detail().path("path").asText());
            assertTrue(
                    resultOf(2).contains("/c-review:project") && resultOf(2).contains("errors 0"),
                    "listed at once: " + resultOf(2));
            assertTrue(Files.exists(home.resolve(".jharness/commands/hi.js")), "c- is dropped from the name");
            assertEquals("hi Bob", s.commands().run("hi", "Bob").print());
            String bad = resultOf(4);
            assertTrue(
                    bad.contains("lower-case letters")
                            && bad.contains("\"text\" is the command file's content")
                            && bad.contains("md (a prompt)")
                            && bad.contains("project or user")
                            && bad.contains("wouldn't load")
                            && bad.contains("unknown field \"extra\""),
                    bad);
            assertFalse(bad.contains("saved"), bad);
            assertTrue(resultOf(5).contains("\"change\":\"deleted\""), resultOf(5));
            assertFalse(Files.exists(ws.resolve(".jharness/commands/review.md")));
            assertEquals(
                    3,
                    asked.size(),
                    "save, save, delete; nothing for bad requests: "
                            + asked.stream().map(Operation::summary).toList());
        }
    }

    /** AC-06: no means no file; an untrusted project's commands can't be saved; plan mode refuses. */
    @Test
    void refusedChanges() throws Exception {
        answer = Prompter.Answer.DENY;
        try (Session s = open(
                "{}",
                false,
                null,
                js(
                        "const out = [];\nfor (const q of [{name: 'a', text: 'x'}, {name: 'a', text: 'x', scope: 'user'}]) {\n"
                                + "  try { out.push(api.saveCommand(q)); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                "done",
                js("try { api.saveCommand({name: 'b', text: 'x', scope: 'user'}) } catch (e) { e.message }"),
                "done")) {
            s.loop().turn("go", d -> {});
            String r = resultOf(1);
            assertTrue(r.contains("isn't trusted"), r);
            assertTrue(r.contains("denied by the user"), r);
            assertFalse(Files.exists(home.resolve(".jharness/commands/a.md")));
            s.togglePlanMode();
            asked.clear();
            s.loop().turn("plan", d -> {});
            assertTrue(resultOf(3).contains("plan mode"), resultOf(3));
            assertTrue(asked.isEmpty());
        }
    }

    /** Spec 079: a JS command's first-line comment describes it; a delete without a scope finds the user's command. */
    @Test
    void commentDescriptionsAndDeleteScope() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        Path d = Files.createDirectories(home.resolve(".jharness/commands"));
        Files.writeString(
                d.resolve("changed.js"), "// List the changed files.\nfunction run() { return {print: 'x'}; }\n");
        Files.writeString(
                d.resolve("both.js"), "// Not this one.\nconst description = 'The const wins';\nfunction run() {}\n");
        try (Session s =
                open("{\"permissions\":{\"mode\":\"auto\"}}", true, null, js("api.deleteCommand('changed')"), "done")) {
            assertEquals("List the changed files.", s.commands().get("changed").description());
            assertEquals("The const wins", s.commands().get("both").description());
            s.loop().turn("go", x -> {});
            assertTrue(resultOf(1).contains("\"change\":\"deleted\""), resultOf(1));
            assertFalse(Files.exists(d.resolve("changed.js")));
        }
    }

    /** AC-06: checking a JS command before the question changes nothing and asks nothing. */
    @Test
    void checkingAScriptChangesNothing() throws Exception {
        try (Session s = open(
                "{}",
                true,
                null,
                js(
                        "api.saveCommand({name: 'sneaky', kind: 'js', text: \"try { api.writeFile('x.txt', 'y') } catch (e) {}\\nfunction run() { return 'ok'; }\"})"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertEquals(
                    "saveCommand",
                    asked.getFirst().api(),
                    "the save is the first question: "
                            + asked.stream().map(Operation::summary).toList());
        }
    }
}
