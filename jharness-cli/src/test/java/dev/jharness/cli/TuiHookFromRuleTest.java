package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 167 (D-203): {@code /hook-from-rule} in the terminal: the list, the recorded model turn, the test, the question. */
class TuiHookFromRuleTest {

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();

    static final String REPLY = """
            A hook for it:

            ```hook
            function preTool(call) {
              if ((call.api === "writeFile" || call.api === "editFile") && /(^|\\/)package-lock\\.json$/.test(call.detail.path || "")) {
                return {block: "package-lock.json is written by npm; change package.json and run npm install"};
              }
              return null;
            }
            ```

            ```json
            {"name": "no-lock-edits", "cases": [
              {"expect": "block", "call": {"api": "writeFile", "detail": {"path": "package-lock.json"}}},
              {"expect": "allow", "call": {"api": "writeFile", "detail": {"path": "package.json"}}}
            ]}
            ```
            """;

    private String run(String input, boolean trusted, String... replies) throws Exception {
        Path home = tmp.resolve("home");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(
                ws.resolve("AGENTS.md"), "# Rules\n\n- Never edit package-lock.json by hand.\n- Use clear names.\n");
        Terminal t = new DumbTerminal(
                "test",
                "dumb",
                new ByteArrayInputStream(input.getBytes(StandardCharsets.UTF_8)),
                screen,
                StandardCharsets.UTF_8);
        t.setSize(org.jline.terminal.Size.of(200, 50));
        Tui tui = new Tui(t, null);
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()).trusted(trusted),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(replies), bus, turns))) {
            choices = List.of(
                    Completion.argChoices("/hook-from-rule", List.of(), s),
                    Completion.argChoices("/hook-from-rule", List.of("--project"), s),
                    Completion.argChoices("/hook-from-rule", List.of("1"), s));
            tui.run(s);
            log = s.logPath();
        }
        events = SessionLog.read(log).stream()
                .map(e -> e.get("type").asText())
                .filter(x -> x.startsWith("hook."))
                .toList();
        return screen.toString(StandardCharsets.UTF_8);
    }

    List<String> events;
    List<List<String>> choices;

    @Test
    void listsTheRulesDraftsTestsAsksAndSavesAfterAYes() throws Exception {
        String sc = run("/hook-from-rule\n/hook-from-rule 1\ny\n/exit\n", false, REPLY);
        assertTrue(sc.contains("Rules in your instruction files; /hook-from-rule N drafts a hook for rule N"), sc);
        assertTrue(sc.contains("  1. Never edit package-lock.json by hand. (AGENTS.md)"), sc);
        assertFalse(sc.contains("Use clear names."), "not an imperative rule: " + sc);
        assertTrue(sc.contains("/hook-from-rule → Never edit package-lock.json by hand."), sc);
        assertTrue(sc.contains("Hook no-lock-edits: 2 of 2 cases passed in the hook sandbox."), sc);
        assertTrue(
                sc.contains(
                        "✓ should block: writeFile {\"path\":\"package-lock.json\"} — blocked: package-lock.json is written by npm"),
                sc);
        assertTrue(sc.contains("✓ should allow: writeFile {\"path\":\"package.json\"} — allowed"), sc);
        assertTrue(
                sc.contains("It would be saved to ~/.jharness/hooks/no-lock-edits.js (your hooks, for every project)"),
                sc);
        assertTrue(sc.contains("Allow saveHook: save hook no-lock-edits to ~/.jharness/hooks/no-lock-edits.js?"), sc);
        assertTrue(sc.contains("[y] yes  [n] no: "), "yes or no only: " + sc);
        assertTrue(
                sc.contains(
                        "Saved ~/.jharness/hooks/no-lock-edits.js. Hooks load only at start, so restart jharness to use it."),
                sc);
        assertTrue(Files.readString(tmp.resolve("home/.jharness/hooks/no-lock-edits.js"))
                .contains("package-lock.json is written by npm"));
        assertEquals(List.of("hook.proposed", "hook.tested", "hook.saved"), events);
    }

    /** A hook whose message names an api call is a draft, not code that never ran. */
    @Test
    void aHookThatNamesAnApiCallIsDrafted() throws Exception {
        String reply = REPLY.replace("change package.json and run npm install", "use api.tool('npm', {op: 'install'})");
        assertNotEquals(REPLY, reply);
        String sc = run("/hook-from-rule 1\ny\n/exit\n", false, reply, reply, reply);
        assertFalse(sc.contains("that code didn't run"), sc);
        assertFalse(sc.contains("no_action"), sc);
        assertTrue(sc.contains("Hook no-lock-edits: 2 of 2 cases passed in the hook sandbox."), sc);
        assertEquals(List.of("hook.proposed", "hook.tested", "hook.saved"), events);
    }

    @Test
    void aNoWritesNothing() throws Exception {
        String sc = run("/hook-from-rule never edit package-lock.json\nn\n/exit\n", false, REPLY);
        assertTrue(sc.contains("Not saved; nothing was written."), sc);
        assertFalse(Files.exists(tmp.resolve("home/.jharness/hooks")));
        assertEquals(List.of("hook.proposed", "hook.tested", "hook.declined"), events);
    }

    @Test
    void anUntrustedProjectIsRefusedBeforeTheModelIsAsked() throws Exception {
        String sc = run("/hook-from-rule --project 1\n/hook-from-rule 7\n/exit\n", false, "never asked");
        assertTrue(sc.contains("Not for this project: this project isn't trusted, so its hooks never load"), sc);
        assertTrue(sc.contains("No rule 7; /hook-from-rule lists 1."), sc);
        assertFalse(sc.contains("never asked"), "no turn ran: " + sc);
        assertFalse(Files.exists(tmp.resolve("ws/.jharness/hooks")));
    }

    @Test
    void aTrustedProjectSavesInItsOwnFolder() throws Exception {
        String sc = run("/hook-from-rule 1 --project\ny\n/exit\n", true, REPLY);
        assertTrue(sc.contains("It would be saved to .jharness/hooks/no-lock-edits.js (this project's hooks)"), sc);
        assertTrue(Files.exists(tmp.resolve("ws/.jharness/hooks/no-lock-edits.js")), sc);
    }

    @Test
    void aRuleThatCantBeAHookGetsAPlainAnswer() throws Exception {
        String sc = run(
                "/hook-from-rule use clear names\n/exit\n",
                false,
                "```json\n{\"cannot\": \"Clear names are a matter of taste; no call shows them.\"}\n```");
        assertTrue(
                sc.contains(
                        "This rule can't become a hook: Clear names are a matter of taste; no call shows them. Nothing was written."),
                sc);
        assertFalse(sc.contains("Allow saveHook"), sc);
        assertEquals(List.of("hook.proposed", "hook.declined"), events);
    }

    @Test
    void helpAndTabNameIt() throws Exception {
        assertTrue(
                Tui.COMMANDS.containsKey("/hook-from-rule"),
                Tui.COMMANDS.keySet().toString());
        assertTrue(Tui.HELP.contains("/hook-from-rule [N|TEXT] [--project]"));
        run("/exit\n", false, "never asked");
        assertEquals(
                List.of(List.of("1", "--project"), List.of("1"), List.of("--project")),
                choices,
                "Tab: the rules' numbers and --project");
    }
}
