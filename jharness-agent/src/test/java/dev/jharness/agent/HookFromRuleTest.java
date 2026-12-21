package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 167 (D-203): {@code /hook-from-rule}: rules from instruction files, the drafted hook's test, saving after a yes. */
class HookFromRuleTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    ReplayProvider replay;
    List<JsonNode> events;

    interface During {
        void run(Session s) throws Exception;
    }

    private void session(String settings, boolean trusted, List<String> replies, During during) throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(trusted),
                (bus, tc) -> replay = ReplayProvider.ofReplies(replies, bus, tc))) {
            during.run(s);
            log = s.logPath();
        }
        events = SessionLog.read(log);
    }

    private List<JsonNode> of(String type) {
        return events.stream().filter(e -> e.get("type").asText().equals(type)).toList();
    }

    static final String RULE = "Never push to main or master.";

    static final String HOOK = """
            function preTool(call) {
              if (call.api === "git" && call.detail.op === "push" && /^(main|master)$/.test(call.detail.ref || "")) {
                return {block: "pushing to " + call.detail.ref + " is not allowed; push a branch"};
              }
              return null;
            }
            """;

    static final String CASES = """
            {"name": "no-push-main", "cases": [
              {"expect": "block", "call": {"api": "git", "kind": "git-write", "detail": {"op": "push", "ref": "main"}}},
              {"expect": "block", "call": {"api": "git", "detail": {"op": "push", "ref": "master"}}},
              {"expect": "allow", "call": {"api": "git", "detail": {"op": "push", "ref": "feature"}}},
              {"expect": "allow", "call": {"api": "readFile", "detail": {"path": "a.txt"}}}
            ]}
            """;

    static String reply(String hook, String cases) {
        return "Here is a hook for the rule.\n\n```hook\n" + hook + "```\n\n```json\n" + cases
                + (cases.endsWith("\n") ? "" : "\n") + "```\n";
    }

    // ---- Rules from instruction files (AC-01)

    @Test
    void rulesComeFromListItemsAndSentencesWithImperativeWords() {
        String agents = """
                # Project rules

                Read the docs first. Never commit on `master`; open a pull request.

                - **Always** run the tests before you finish.
                - Use tabs.
                - Don't edit files under generated/, they are
                  rewritten by the build.
                1. No production code without a spec.

                | Rule | Why |
                | --- | --- |
                | Never do X | table rows are not rules |

                ```sh
                # never run this
                rm -rf /
                ```
                <!-- never in a comment -->
                You must keep CHANGELOG.md in order.
                """;
        List<HookFromRule.Rule> rules = HookFromRule.rules(List.of(
                new InstructionFiles.File("AGENTS.md", agents),
                new InstructionFiles.File(
                        "~/.jharness/JHARNESS.md",
                        "- Never commit on `master`; open a pull request.\n- Do not push to main.\n")));
        assertEquals(
                List.of(
                        "Never commit on `master`; open a pull request.",
                        "Always run the tests before you finish.",
                        "Don't edit files under generated/, they are rewritten by the build.",
                        "No production code without a spec.",
                        "You must keep CHANGELOG.md in order.",
                        "Do not push to main."),
                rules.stream().map(HookFromRule.Rule::text).toList());
        assertEquals("AGENTS.md", rules.getFirst().file());
        assertEquals(
                "~/.jharness/JHARNESS.md",
                rules.getLast().file(),
                "a rule found twice is listed once, at its first file");
    }

    @Test
    void aSessionListsTheRulesOfItsInstructionFilesAndTheUsersOwn() throws Exception {
        Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(tmp.resolve("ws/AGENTS.md"), "- Never push to main.\n");
        Files.writeString(tmp.resolve("ws/JHARNESS.md"), "Always write tests.\n");
        Files.createDirectories(tmp.resolve("home/.jharness"));
        Files.writeString(tmp.resolve("home/.jharness/JHARNESS.md"), "- Don't use npx.\n");
        session("{}", false, List.of("done"), s -> {
            List<HookFromRule.Rule> rules = s.instructionRules();
            assertEquals(
                    List.of(
                            "Never push to main. (AGENTS.md)",
                            "Always write tests. (JHARNESS.md)",
                            "Don't use npx. (~/.jharness/JHARNESS.md)"),
                    rules.stream().map(r -> r.text() + " (" + r.file() + ")").toList());
        });
    }

    @Test
    void manyRulesAreCappedAndLongOnesCut() {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < 60; i++) {
            b.append("- Never do thing ").append(i).append(".\n");
        }
        b.append("- Never ").append("x".repeat(400)).append('\n');
        assertEquals(
                HookFromRule.MAX_RULES,
                HookFromRule.rules(List.of(new InstructionFiles.File("AGENTS.md", b.toString())))
                        .size());
        String longOne = HookFromRule.rules(List.of(new InstructionFiles.File("A", "- Never " + "x".repeat(400))))
                .getFirst()
                .text();
        assertEquals(HookFromRule.RULE_CHARS, longOne.length());
        assertTrue(longOne.endsWith("…"));
    }

    // ---- The model's reply (AC-02)

    @Test
    void theReplyIsReadOrSaysWhatIsWrong() {
        HookFromRule.Reply ok = HookFromRule.parse(reply(HOOK, CASES));
        assertNull(ok.problem());
        assertEquals("no-push-main", ok.name());
        assertEquals(4, ok.cases().size());
        assertEquals("git-write", ok.cases().get(1).kind(), "a case without a kind gets the api's");
        assertEquals("read", ok.cases().get(3).kind());
        assertEquals(
                "not checkable: style is taste",
                HookFromRule.parse("```json\n{\"cannot\": \"not checkable: style is taste\"}\n```")
                        .cannot());
        assertTrue(HookFromRule.parse("```js\n" + HOOK + "```\n```json\n" + CASES + "```")
                .problem()
                .contains("no block marked hook"));
        assertTrue(HookFromRule.parse("```hook\n" + HOOK + "```").problem().contains("no json block"));
        assertTrue(HookFromRule.parse(reply(HOOK, CASES.replace("no-push-main", "No Push")))
                .problem()
                .contains("isn't a hook name"));
        assertTrue(HookFromRule.parse(reply(
                        HOOK, "{\"name\": \"x\", \"cases\": [{\"expect\": \"block\", \"call\": {\"api\": \"git\"}}]}"))
                .problem()
                .contains("at least one call to block and one to allow"));
        assertTrue(HookFromRule.parse(reply(
                        HOOK, "{\"name\": \"x\", \"cases\": [{\"expect\": \"maybe\", \"call\": {\"api\": \"git\"}}]}"))
                .problem()
                .contains("expect (block or allow)"));
        assertTrue(HookFromRule.parse(reply(HOOK, "{not json")).problem().contains("isn't JSON"));
        assertTrue(HookFromRule.parse("").problem().contains("no reply"));
    }

    @Test
    void thePromptNamesTheRuleTheFormatAndThatNothingIsWritten() {
        String p = HookFromRule.prompt(RULE, "AGENTS.md");
        assertTrue(p.contains(RULE) && p.contains("(from AGENTS.md)"), p);
        assertTrue(p.contains("```hook") && p.contains("{\"cannot\":"), p);
        assertTrue(p.contains("write nothing"), p);
        assertTrue(JsBlocks.find(p).isEmpty(), "the prompt itself has no block that would run");
    }

    // ---- The test run (AC-03)

    @Test
    void aHookThatPassesItsCasesIsReadyAndNothingIsWrittenYet() throws Exception {
        session("{}", false, List.of(reply(HOOK, CASES)), s -> {
            String r = s.loop()
                    .turn(HookFromRule.prompt(RULE, "AGENTS.md"), d -> {})
                    .reply();
            HookFromRule.Draft d = s.draftHook(RULE, "AGENTS.md", r, false);
            assertTrue(d.ready(), String.valueOf(d.problem()));
            assertEquals(4, d.passed());
            assertEquals("~/.jharness/hooks/no-push-main.js", d.shown());
            assertTrue(d.results().getFirst().reason().contains("pushing to main is not allowed"));
            assertFalse(Files.exists(home.resolve(".jharness/hooks")), "nothing is written before the user's yes");
        });
        assertEquals(
                "[/hook-from-rule] Turn this rule",
                replay.requests().getFirst().messages().getLast().content().substring(0, 32),
                "one normal turn with the dedicated prompt");
        JsonNode p = of("hook.proposed").getFirst();
        assertTrue(p.get("hookable").asBoolean());
        assertEquals("no-push-main", p.get("name").asText());
        assertEquals("user", p.get("scope").asText());
        JsonNode t = of("hook.tested").getFirst();
        assertEquals(4, t.get("passed").asInt());
        assertEquals(0, t.get("failed").asInt());
        assertEquals("main", p.get("agent").asText(), "host-stamped in the main agent's turn");
        assertTrue(of("hook.saved").isEmpty() && of("hook.declined").isEmpty());
    }

    @Test
    void aFailingCaseIsShownAndTheHookCantBeSaved() throws Exception {
        String loose = HOOK.replace("(main|master)", "main");
        session("{}", false, List.of("done"), s -> {
            HookFromRule.Draft d = s.draftHook(RULE, null, reply(loose, CASES), false);
            assertFalse(d.ready());
            assertEquals("1 of 4 cases failed", d.problem());
            HookFromRule.CaseResult bad = d.results().get(1);
            assertFalse(bad.passed());
            assertEquals("allow", bad.outcome());
            assertTrue(
                    HookFromRule.line(bad)
                            .startsWith("✗ should block: git {\"op\":\"push\",\"ref\":\"master\"} — allowed"),
                    HookFromRule.line(bad));
            assertEquals("Nothing to save.", s.saveHook(d, true));
        });
        assertEquals(1, of("hook.tested").getFirst().get("failed").asInt());
        assertEquals("tests", of("hook.declined").getFirst().get("by").asText());
        assertFalse(Files.exists(home.resolve(".jharness/hooks")));
    }

    @Test
    void aHookThatThrowsFailsItsCases() throws Exception {
        String throwing = "function preTool(call) { if (call.api === 'git') throw new Error('boom'); return null; }\n";
        session("{}", false, List.of("done"), s -> {
            HookFromRule.Draft d = s.draftHook(RULE, null, reply(throwing, CASES), false);
            assertFalse(d.ready());
            HookFromRule.CaseResult c = d.results().getFirst();
            assertEquals("error", c.outcome());
            assertTrue(c.reason().contains("boom"), c.reason());
            assertFalse(c.passed(), "a hook that throws blocks the real call, but isn't one to save");
            assertTrue(d.results().get(3).passed(), "the other cases still run");
        });
    }

    @Test
    void aHookThatRunsTooLongHitsTheHookSandboxLimitAndTheRestAreSkipped() throws Exception {
        String spin = "function preTool(call) { for (;;) {} }\n";
        long t0 = System.nanoTime();
        session("{\"sandbox\": {\"subagent\": {\"sandbox.MaxCPUTime\": \"500ms\"}}}", false, List.of("done"), s -> {
            HookFromRule.Draft d = s.draftHook(RULE, null, reply(spin, CASES), false);
            assertFalse(d.ready());
            assertEquals("limit", d.results().getFirst().outcome());
            assertTrue(
                    d.results().getFirst().reason().contains("sandbox limit"),
                    d.results().getFirst().reason());
            assertEquals(
                    List.of("skipped", "skipped", "skipped"),
                    d.results().subList(1, 4).stream()
                            .map(HookFromRule.CaseResult::outcome)
                            .toList());
        });
        assertTrue(java.time.Duration.ofNanos(System.nanoTime() - t0).toSeconds() < 30, "one limit, not one per case");
    }

    @Test
    void aHookThatDoesntLoadOrHasNoPreToolIsNotSaved() throws Exception {
        session("{}", false, List.of("done"), s -> {
            HookFromRule.Draft broken = s.draftHook(RULE, null, reply("function preTool( {\n", CASES), false);
            assertTrue(broken.problem().startsWith("the hook doesn't load: doesn't run"), broken.problem());
            HookFromRule.Draft stopOnly =
                    s.draftHook(RULE, null, reply("function stop(turn) { return null; }\n", CASES), false);
            assertTrue(stopOnly.problem().contains("defines no preTool"), stopOnly.problem());
        });
        assertEquals(2, of("hook.declined").size());
    }

    @Test
    void theHooksApiCallsAreRefusedWhileItIsTested() throws Exception {
        String writer =
                "function preTool(call) { try { api.writeFile('planted.txt', 'x'); } catch (e) { return {block: e.message}; } return null; }\n";
        session("{}", false, List.of("done"), s -> {
            HookFromRule.Draft d = s.draftHook(RULE, null, reply(writer, CASES), false);
            assertTrue(
                    d.results().getFirst().reason().contains("can't call the api"),
                    d.results().getFirst().reason());
        });
        assertFalse(Files.exists(ws.resolve("planted.txt")));
    }

    @Test
    void aRuleThatCantBeCheckedGetsAPlainAnswerAndNothingIsWritten() throws Exception {
        session(
                "{}",
                false,
                List.of("```json\n{\"cannot\": \"Clear names are a matter of taste; no call shows them.\"}\n```"),
                s -> {
                    String r = s.loop()
                            .turn(HookFromRule.prompt("Use clear names.", null), d -> {})
                            .reply();
                    HookFromRule.Draft d = s.draftHook("Use clear names.", null, r, false);
                    assertFalse(d.ready());
                    assertEquals("Clear names are a matter of taste; no call shows them.", d.cannot());
                    assertEquals("Nothing to save.", s.saveHook(d, true));
                });
        assertFalse(of("hook.proposed").getFirst().get("hookable").asBoolean());
        assertEquals("model", of("hook.declined").getFirst().get("by").asText());
        assertTrue(of("hook.tested").isEmpty());
        assertFalse(Files.exists(home.resolve(".jharness/hooks")));
    }

    // ---- Confirmation and saving (AC-04)

    @Test
    void aNoWritesNothing() throws Exception {
        session("{}", false, List.of("done"), s -> {
            HookFromRule.Draft d = s.draftHook(RULE, null, reply(HOOK, CASES), false);
            assertEquals("Not saved; nothing was written.", s.saveHook(d, false));
        });
        assertFalse(Files.exists(home.resolve(".jharness/hooks")));
        assertEquals("user", of("hook.declined").getFirst().get("by").asText());
        assertTrue(of("hook.saved").isEmpty());
    }

    static final String LOCK_HOOK = """
            function preTool(call) {
              if ((call.api === "writeFile" || call.api === "editFile") && /(^|\\/)package-lock\\.json$/.test(call.detail.path || "")) {
                return {block: "package-lock.json is written by npm"};
              }
              return null;
            }
            """;

    static final String LOCK_CASES = """
            {"name": "no-lock-edits", "cases": [
              {"expect": "block", "call": {"api": "writeFile", "detail": {"path": "package-lock.json"}}},
              {"expect": "block", "call": {"api": "editFile", "detail": {"path": "web/package-lock.json"}}},
              {"expect": "allow", "call": {"api": "writeFile", "detail": {"path": "package.json"}}},
              {"expect": "allow", "call": {"api": "readFile", "detail": {"path": "package-lock.json"}}}
            ]}
            """;

    @Test
    void aYesSavesTheUsersHookWhichLoadsAndBlocksAtTheNextStart() throws Exception {
        session("{}", false, List.of("done"), s -> {
            HookFromRule.Draft d =
                    s.draftHook("Never edit package-lock.json by hand.", null, reply(LOCK_HOOK, LOCK_CASES), false);
            assertEquals(
                    "Saved ~/.jharness/hooks/no-lock-edits.js. Hooks load only at start, so restart jharness to use it.",
                    s.saveHook(d, true));
            assertEquals(
                    List.of("hooks", "no-lock-edits", "user", "start-only"),
                    s.extensionChanges("hooks").stream()
                            .map(c -> List.of(c.kind(), c.name(), c.scope(), c.what()))
                            .findFirst()
                            .orElseThrow(),
                    "/extensions hooks names it for a restart");
        });
        Path f = home.resolve(".jharness/hooks/no-lock-edits.js");
        assertEquals(LOCK_HOOK, Files.readString(f));
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(f)));
        JsonNode saved = of("hook.saved").getFirst();
        assertEquals("~/.jharness/hooks/no-lock-edits.js", saved.get("path").asText());
        // The next start loads it like any hook, and it blocks the write.
        session(
                "{}",
                false,
                List.of(
                        "```js\ntry { api.writeFile('package-lock.json', '{}'); 'written' } catch (e) { e.message }\n```",
                        "done"),
                s -> {
                    s.loop().turn("write", d -> {});
                });
        assertTrue(
                replay.requests()
                        .get(1)
                        .messages()
                        .getLast()
                        .content()
                        .contains("blocked by hook no-lock-edits: package-lock.json is written by npm"),
                replay.requests().get(1).messages().getLast().content());
        assertFalse(Files.exists(ws.resolve("package-lock.json")));
    }

    @Test
    void anExistingHookIsNeverReplaced() throws Exception {
        Files.createDirectories(tmp.resolve("home/.jharness/hooks"));
        Files.writeString(tmp.resolve("home/.jharness/hooks/no-push-main.js"), "function stop() {}\n");
        session("{}", false, List.of("done"), s -> {
            HookFromRule.Draft d = s.draftHook(RULE, null, reply(HOOK, CASES), false);
            assertEquals("~/.jharness/hooks/no-push-main-2.js", d.shown());
            Files.writeString(d.path(), "planted meanwhile");
            assertTrue(s.saveHook(d, true).contains("a file is there already"));
        });
        assertEquals("function stop() {}\n", Files.readString(home.resolve(".jharness/hooks/no-push-main.js")));
        assertEquals("planted meanwhile", Files.readString(home.resolve(".jharness/hooks/no-push-main-2.js")));
        assertEquals("error", of("hook.declined").getFirst().get("by").asText());
    }

    // ---- Trust (AC-05)

    @Test
    void anUntrustedProjectCantReceiveAProjectHook() throws Exception {
        session("{}", false, List.of("done"), s -> {
            assertNotNull(s.projectHookProblem());
            HookFromRule.Draft d = s.draftHook(RULE, null, reply(HOOK, CASES), true);
            assertEquals(".jharness/hooks/no-push-main.js", d.shown());
            assertTrue(s.saveHook(d, true).startsWith("Not saved: this project isn't trusted"));
        });
        assertFalse(Files.exists(ws.resolve(".jharness/hooks")));
        assertEquals("trust", of("hook.declined").getFirst().get("by").asText());
    }

    @Test
    void aTrustedProjectGetsItsHookInItsOwnFolder() throws Exception {
        session("{}", true, List.of("done"), s -> {
            assertNull(s.projectHookProblem());
            HookFromRule.Draft d = s.draftHook(RULE, null, reply(HOOK, CASES), true);
            assertTrue(s.saveHook(d, true).startsWith("Saved .jharness/hooks/no-push-main.js."));
        });
        Path f = ws.resolve(".jharness/hooks/no-push-main.js");
        assertEquals(HOOK, Files.readString(f));
        assertEquals("rw-r--r--", PosixFilePermissions.toString(Files.getPosixFilePermissions(f)));
        assertEquals("project", of("hook.saved").getFirst().get("scope").asText());
    }

    @Test
    void aLinkedHooksFolderIsNotWrittenThrough() throws Exception {
        Path elsewhere = Files.createDirectories(tmp.resolve("elsewhere"));
        Files.createDirectories(tmp.resolve("ws/.jharness"));
        Files.createSymbolicLink(tmp.resolve("ws/.jharness/hooks"), elsewhere);
        session("{}", true, List.of("done"), s -> {
            HookFromRule.Draft d = s.draftHook(RULE, null, reply(HOOK, CASES), true);
            assertTrue(s.saveHook(d, true).contains("is a link"));
        });
        try (var l = Files.list(elsewhere)) {
            assertEquals(0, l.count());
        }
    }
}
