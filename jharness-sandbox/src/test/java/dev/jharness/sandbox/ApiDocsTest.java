package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.PermissionGate;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 086: api.d.ts without its help-only types for the prompt, and api.help for one method or type in full. */
class ApiDocsTest {

    @TempDir
    Path tmp;

    // Spec 200: PullRequestList and PullRequestView, as PullRequest.
    // Spec 122: ContextJson, DeleteFolderResultJson, ModelsJson, StatJson and MoveResultJson moved here to make room
    // for skills.
    static final List<String> HELP_ONLY = List.of(
            "ContextJson",
            "ReadBytesOptions",
            "ReadBytesRequest",
            "BytesJson",
            "DeleteFolderResultJson",
            "ProcessesJson",
            "ProcessOutputJson",
            "PullRequest",
            "PullRequestList",
            "PullRequestView",
            "ToolsJson",
            "CustomAgentsJson",
            "AgentRequest",
            "AgentRef",
            "AgentResultJson",
            "ModelsJson",
            "McpResultJson",
            "CodeRequest",
            "CodeResultJson",
            "CommandsJson",
            "CommandRef",
            "CommandRequest",
            "CommandResultJson",
            "FunctionsJson",
            "FunctionRef",
            "StatJson",
            "MoveResultJson",
            "FunctionRequest",
            "FunctionResultJson",
            "SkillsJson",
            "SkillJson",
            "SkillRequest",
            "SkillResultJson",
            "AgentEvent");

    /** AC-01: the prompt form leaves out the help-only types, names them once, and keeps every method. */
    @Test
    void thePromptFormLeavesOutHelpOnlyTypes() {
        ApiDocs d = ApiDocs.shipped();
        assertEquals(HELP_ONLY, d.helpOnly());
        String p = d.prompt();
        for (String t : HELP_ONLY) {
            assertFalse(p.contains("type " + t + " ") || p.contains("interface " + t + " "), t + " is in the prompt");
        }
        assertTrue(
                p.contains(
                        "/** Described by api.help(NAME), with the methods that use them: ContextJson, ReadBytesOptions, "),
                p);
        assertFalse(p.contains("@help"));
        for (String m : d.methods()) {
            assertTrue(p.contains("  " + m + "("), m + " is missing from the prompt");
        }
        assertTrue(p.contains("interface SpawnRequest"), "the common types stay");
        assertTrue(
                p.length() < AgentIsolate.apiDeclaration().length() * 4 / 5, "at least a fifth shorter: " + p.length());
        assertEquals(44, d.methods().size());
    }

    /** AC-02: a method comes with its doc, its signature and every type it uses, also the types those use. */
    @Test
    void helpShowsAMethodWithItsTypes() {
        ApiDocs d = ApiDocs.shipped();
        String h = d.help("saveAgent", null);
        assertTrue(h.startsWith("```ts\n// api.saveAgent\n/** Creates or replaces a custom agent"), h);
        assertTrue(h.contains("saveAgent(request: AgentRequest): AgentResultJson;"), h);
        assertTrue(h.contains("interface AgentRequest {") && h.contains("maxSteps 1 to 500"), h);
        assertTrue(h.contains("type AgentResultJson = string;"), h);
        assertFalse(h.contains("@help"), h);
        assertTrue(h.endsWith("```"), h);
        String r = d.help("api.readBytes()", null);
        assertTrue(
                r.contains("type ReadBytesRequest")
                        && r.contains("type ReadBytesOptions")
                        && r.contains("type BytesJson"),
                r);
        String t = d.help("ReadBytesRequest", null);
        assertTrue(
                t.startsWith("```ts\n/** readBytes' path and options") && t.contains("type ReadBytesOptions"),
                "a type and what it uses: " + t);
        assertTrue(
                d.help("git", null).contains("type GitRequest")
                        && d.help("git", null).contains("interface Timed"),
                "common types too");
        assertEquals(
                "What the user can type in JHarness; you can't run these, the user types them.\n\nthe guide",
                d.help("jharness", "the guide"));
        var e = assertThrows(IllegalArgumentException.class, () -> d.help("nope", null));
        assertTrue(
                e.getMessage().contains("api.help knows no \"nope\"")
                        && e.getMessage().contains("\"jharness\""),
                e.getMessage());
        assertThrows(IllegalArgumentException.class, () -> d.help("jharness", null));
    }

    /** AC-02: from agent code, as a string or {name}; a read every mode allows. */
    @Test
    void agentCodeCallsIt() throws Exception {
        Fixture fx = new Fixture(tmp);
        try (AgentIsolate iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus)) {
            List<dev.jharness.security.Operation> ops = new java.util.ArrayList<>();
            PermissionGate record = op -> {
                ops.add(op);
                return dev.jharness.security.Decision.allow("test");
            };
            RunResult r = iso.run(
                    "api.help('saveCommand') + '\\n---\\n' + api.help({name: 'CommandRef'})", fx.services(record));
            assertEquals("ok", r.status(), r.toString());
            assertTrue(
                    r.value().contains("interface CommandRequest") && r.value().contains("interface CommandRef"),
                    r.value());
            assertTrue(
                    ops.stream().allMatch(o -> o.kind() == dev.jharness.security.Operation.Kind.READ),
                    "a read: " + ops);
            RunResult bad = iso.run(
                    "try { api.help({name: 'x', extra: 1}) } catch (e) { e.message }",
                    fx.services(PermissionGate.allowAll()));
            assertTrue(bad.value().contains("extra"), bad.value());
        }
    }
}
