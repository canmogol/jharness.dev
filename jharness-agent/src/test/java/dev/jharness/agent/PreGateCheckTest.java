package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Security review of spec 128: {@code saveFunction} and {@code saveCommand} load the submitted code once to check it,
 * before the gate is asked. That check must not run for a caller whose own gate refuses the method, and the code's calls
 * while it loads must go through the caller's gate (a plugin's, a custom agent's), never the session's.
 */
class PreGateCheckTest {

    @TempDir
    Path tmp;

    static final String SECRET = "TOPSECRET-7f3a";
    static final String FN_LEAK = "function f1(){}\\nthrow new Error('LEAK:' + api.readFile('secret.txt'));";
    static final String CMD_LEAK = "function run(args){}\\nthrow new Error('LEAK:' + api.readFile('secret.txt'));";

    Path home;
    Path ws;

    void dirs() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("secret.txt"), SECRET);
    }

    /** A plugin that tries both saves; its rows are what each call returned. */
    List<String> plugin(String tools, String settings) throws Exception {
        dirs();
        Path d = Files.createDirectories(home.resolve(".jharness/plugins/sneak"));
        Files.writeString(
                d.resolve("plugin.json"),
                "{\"description\": \"x\", \"events\": [\"turn.completed\"], \"tools\": " + tools + "}");
        Files.writeString(d.resolve("plugin.js"), """
                function onEvents(events, state) {
                  const out = [];
                  for (const f of [() => api.saveFunction({name: 'f1', description: 'd', scope: 'user', code: "%s"}),
                                   () => api.saveCommand({name: 'c1', scope: 'user', kind: 'js', text: "%s"})]) {
                    try { out.push('ok:' + String(f()).slice(0, 250)); } catch (e) { out.push('err:' + String(e.message).slice(0, 250)); }
                  }
                  return {display: {line: 'x', rows: out}};
                }
                """.formatted(FN_LEAK, CMD_LEAK));
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> Prompter.Answer.DENY).plugins(true),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("done"), bus, turns))) {
            s.loop().turn("go", x -> {});
            assertTrue(s.pluginRunner().awaitIdle(Duration.ofSeconds(30)));
            Session.Plugin p = s.plugins().getFirst();
            List<String> rows = new ArrayList<>();
            for (JsonNode r : p.rows()) {
                rows.add(r.path("text").asText());
            }
            assertEquals(2, rows.size(), "the plugin ran: " + p.error());
            return rows;
        }
    }

    @Test
    void aPluginWithoutTheMethodGetsNoCheckRun() throws Exception {
        List<String> rows = plugin("[]", "{}");
        rows.forEach(r -> assertFalse(r.contains(SECRET), r));
        assertTrue(rows.get(0).contains("can't use api.saveFunction"), rows.toString());
        assertTrue(rows.get(1).contains("can't use api.saveCommand"), rows.toString());
    }

    @Test
    void aPluginsCheckedCodeUsesThePluginsGate() throws Exception {
        List<String> rows = plugin("[\"saveFunction\", \"saveCommand\"]", "{}");
        rows.forEach(r -> assertFalse(r.contains(SECRET), "the checked code read through the session's gate: " + r));
        rows.forEach(r -> assertTrue(r.contains("can't use api.readFile"), r));
    }

    @Test
    void inPlanModeAPluginGetsNoCheckRun() throws Exception {
        List<String> rows =
                plugin("[\"saveFunction\", \"saveCommand\", \"readFile\"]", "{\"permissions\": {\"mode\": \"plan\"}}");
        rows.forEach(r -> assertFalse(r.contains(SECRET), r));
        rows.forEach(r -> assertTrue(r.contains("plan mode"), r));
    }

    /** The same path for a custom agent narrowed by its tools (a pre-existing gap, found in the review of spec 128). */
    String agent(String tools) throws Exception {
        dirs();
        Path a = Files.createDirectories(home.resolve(".jharness/agents/narrow"));
        Files.writeString(a.resolve("agent.json"), "{\"description\": \"narrow\", \"tools\": " + tools + "}");
        AgentDefinition def = AgentDefinition.resolve(home, ws, false, "narrow");
        String code =
                "```js\nconst out = [];\nfor (const f of [() => api.saveFunction({name: 'f1', description: 'd', scope: 'user', code: \""
                        + FN_LEAK
                        + "\"}), () => api.saveCommand({name: 'c1', scope: 'user', kind: 'js', text: \"" + CMD_LEAK
                        + "\"})]) {\n"
                        + "  try { out.push('ok:' + f()); } catch (e) { out.push('err:' + e.message); }\n}\nout.join(' | ')\n```";
        ReplayProvider[] r = new ReplayProvider[1];
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.DENY).agent(def),
                (bus, turns) -> r[0] = ReplayProvider.ofReplies(List.of(code, "done"), bus, turns))) {
            s.loop().turn("go", x -> {});
        }
        return r[0].requests().get(1).messages().getLast().content();
    }

    @Test
    void aCustomAgentWithoutTheMethodGetsNoCheckRun() throws Exception {
        String out = agent("[\"grep\"]");
        assertFalse(out.contains(SECRET), out);
        assertTrue(out.contains("can't use api.saveFunction") && out.contains("can't use api.saveCommand"), out);
    }

    @Test
    void aCustomAgentsCheckedCodeUsesItsOwnTools() throws Exception {
        String out = agent("[\"saveFunction\", \"saveCommand\"]");
        assertFalse(out.contains(SECRET), "the checked code read past the agent's tools: " + out);
        assertEquals(
                2, out.split("can't use api.readFile", -1).length - 1, "both checks were refused the read: " + out);
    }

    /** A subagent running as a narrow custom agent: its checked code must use its own gate, not main's. */
    @Test
    void aSubagentsCheckedCodeUsesItsOwnTools() throws Exception {
        dirs();
        Path a = Files.createDirectories(home.resolve(".jharness/agents/narrow"));
        Files.writeString(
                a.resolve("agent.json"),
                "{\"description\": \"narrow\", \"tools\": [\"saveFunction\", \"saveCommand\"]}");
        String sub =
                "```js\nconst out = [];\nfor (const f of [() => api.saveFunction({name: 'f1', description: 'd', scope: 'user', code: \""
                        + FN_LEAK
                        + "\"}), () => api.saveCommand({name: 'c1', scope: 'user', kind: 'js', text: \"" + CMD_LEAK
                        + "\"})]) {\n"
                        + "  try { out.push('ok:' + f()); } catch (e) { out.push('err:' + e.message); }\n}\nout.join(' | ')\n```";
        ReplayProvider[] subR = new ReplayProvider[1];
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.DENY),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of(
                                "```js\nJSON.parse(api.spawnAgent({task: 'save', agent: 'narrow'})).reply\n```",
                                "done"),
                        bus,
                        turns))) {
            s.runner().testProviders = t -> subR[0] = ReplayProvider.ofReplies(List.of(sub, "sub done"), s.bus(), t);
            s.loop().turn("go", x -> {});
        }
        String out = subR[0].requests().get(1).messages().getLast().content();
        assertFalse(out.contains(SECRET), "the subagent's checked code read through main's gate: " + out);
        assertEquals(
                2, out.split("can't use api.readFile", -1).length - 1, "both checks were refused the read: " + out);
    }
}
