package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class SystemPromptTest {

    @Test
    void containsApiExamplesRulesAndContext() {
        String p = SystemPrompt.build("{\"workspace\":\"/w\",\"git\":{\"branch\":\"main\"}}");
        assertTrue(p.contains("declare const api"), "api.d.ts");
        assertTrue(
                p.contains(
                        "editFile(path: string | { path: string; oldText: string; newText: string }, oldText?: string, newText?: string)"));
        assertTrue(p.contains("api.git({op: \"commit\""), "examples");
        assertTrue(p.contains("One `js` block per reply"), "rules");
        assertTrue(p.contains("reply without any code block"), "rules");
        assertTrue(p.contains("\"branch\":\"main\""), "context");
        assertFalse(p.contains("{{"), "unfilled slot");
        assertFalse(p.contains("Project instructions"));
        // Spec 086: 32,150 characters before; the rare types and the guide are behind api.help.
        // Spec 180: api.code's line and its two help-only type names, with its types behind api.help.
        assertTrue(p.length() < 25_500, "the system prompt grew: " + p.length());
        assertFalse(p.contains("interface AgentRequest"), "help-only types stay out");
        assertTrue(p.contains("help(name: string | { name: string }): string;"));
    }

    @Test
    void memoryFilesGoInUnderTheirHeadingsAndAreCut() {
        String p = SystemPrompt.build("{}", "Run tests with mvn -q.", "Answer briefly.");
        assertTrue(p.contains("# Project instructions (JHARNESS.md)\n\nRun tests with mvn -q."), p);
        assertTrue(p.contains("# Your user's instructions (~/.jharness/JHARNESS.md)\n\nAnswer briefly."));
        String big = SystemPrompt.build("{}", "x".repeat(40_000), null);
        assertTrue(big.contains("[cut at 32 KB]"));
        assertFalse(big.contains("x".repeat(32 * 1024 + 1)));
    }

    /** Spec 118 AC-07: a tool that isn't installed costs one line; installed ones list their operations and fields. */
    @Test
    void toolsThatArentInstalledGetOneLine() {
        var defaults = dev.jharness.process.ToolDefinitions.defaults().tools().values();
        var none = dev.jharness.events.Json.array();
        var all = dev.jharness.events.Json.array();
        for (var d : defaults) {
            none.add(d.describe()
                    .put("available", false)
                    .put("reason", d.executable() + " was not found on PATH outside the workspace"));
            all.add(d.describe().put("available", true));
        }
        String missing = SystemPrompt.tools(dev.jharness.events.Json.write(none));
        assertTrue(
                missing.contains(
                        "- cargo (not available: cargo was not found on PATH outside the workspace)\n\n- go ("),
                missing);
        assertFalse(missing.contains("operations:"), missing);
        String installed = SystemPrompt.tools(dev.jharness.events.Json.write(all));
        assertTrue(
                installed.contains("- cargo: Cargo for Rust.")
                        && installed.contains("test (package, release, locked, filter)"),
                installed);
        assertTrue(installed.length() < 9_000, "every shipped tool installed: " + installed.length());
        // Spec 149 AC-09: one line points at add and remove, only when a tool that has them can run.
        assertTrue(
                installed.contains("Add or remove a dependency with the tool's add and remove operations"), installed);
        assertTrue(installed.contains("add (dev, package, version)"), installed);
        assertFalse(missing.contains("Add or remove a dependency"), missing);
        String untrusted =
                SystemPrompt.tools("[{\"name\":\"uv\",\"available\":false,\"reason\":\"this project isn't trusted\","
                        + "\"operations\":{\"sync\":[]}}]");
        assertTrue(untrusted.contains("operations: sync"), "only a missing program shortens the entry: " + untrusted);
    }
}
